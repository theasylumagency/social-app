import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { createMetaClient, MetaGraphError, type MetaConfig } from "../src/infrastructure/meta/graph"

const config: MetaConfig = {
  appId: "123456", configId: "987654", appSecret: "secret-test-only", version: "v27.0",
  redirectUri: "https://app.unda.pro/api/meta/callback",
}
const state = "T".repeat(43)
const user = "user-private"
const page = "page-private"
const selected = { id: "2345", name: "საცდელი გვერდი", tasks: ["ANALYZE", "CREATE_CONTENT"] }
const listing = { data: [selected] }
const grant = { id: selected.id, access_token: page }
const identity = { id: selected.id, name: selected.name }

function fixture(...responses: unknown[]) {
  const requests: Request[] = []
  const client = createMetaClient(config, async (url, init) => {
    requests.push(new Request(url, init))
    const result = responses.shift()
    if (result instanceof Error) throw result
    return result instanceof Response ? result : Response.json(result ?? {})
  })
  return { requests, client }
}

test("Business login uses a pinned configuration and code grant without adding permissions", () => {
  const { client, requests } = fixture()
  const url = new URL(client.loginUrl(state))
  assert.equal(url.origin + url.pathname, "https://www.facebook.com/v27.0/dialog/oauth")
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: config.appId, config_id: config.configId, state, redirect_uri: config.redirectUri, response_type: "code",
  })
  assert.equal(requests.length, 0)
  assert.throws(() => client.loginUrl("bad"), MetaGraphError)
  for (const override of [{ appId: "0" }, { configId: "" }, { version: "v27.0/../feed" },
    { appSecret: "bad\nheader" }, { redirectUri: "http://app.unda.pro/api/meta/callback" },
    { redirectUri: config.redirectUri + "?other=1" }, { redirectUri: "https://u:p@example.com" },
    { redirectUri: "https://other.invalid/api/meta/callback" }]) {
    assert.throws(() => createMetaClient({ ...config, ...override }), MetaGraphError)
  }
})

test("authorization code, redirect URI and secret are sent only in the token exchange form", async () => {
  const { client, requests } = fixture({ access_token: user, token_type: "bearer" })
  const code = "one-use+code=="
  assert.equal(await client.exchange(code), user)
  const req = requests[0]!
  assert.equal(req.url, "https://graph.facebook.com/v27.0/oauth/access_token")
  assert.equal(req.method, "POST")
  assert.equal(req.headers.get("authorization"), null)
  assert.equal(req.redirect, "manual")
  assert.equal(req.cache, "no-store")
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await req.text())), {
    client_id: config.appId, grant_type: "authorization_code", client_secret: config.appSecret, redirect_uri: config.redirectUri, code,
  })
  await assert.rejects(client.exchange(""), MetaGraphError)
  assert.equal(requests.length, 1)
})

test("listing reads no tokens, follows only the opaque cursor, never paging.next, and removes raw fields", async () => {
  const { client, requests } = fixture(
    { data: [], paging: { next: "https://foreign.invalid/other?token=sentinel", cursors: { after: "opaque+cursor==" } } },
    { data: [{ ...selected, access_token: page, category: "test" }], paging: { cursors: { after: "final" } } },
  )
  assert.deepEqual(await client.pages(user), [selected])
  assert.equal(requests.length, 2)
  for (const [i, req] of requests.entries()) {
    const url = new URL(req.url)
    assert.equal(url.origin + url.pathname, "https://graph.facebook.com/v27.0/me/accounts")
    assert.equal(url.searchParams.get("fields"), "id,name,tasks")
    assert.equal(url.searchParams.get("after"), i ? "opaque+cursor==" : null)
    assert.ok(!req.url.includes("sentinel"))
  }
})

test("selection rechecks grants and verifies the selected Page token using a separate read-only identity call", async () => {
  const { client, requests } = fixture(listing, grant, identity)
  assert.deepEqual(await client.verifyPage(user, selected.id), selected)
  assert.deepEqual(requests.map(req => new URL(req.url).pathname), ["/v27.0/me/accounts", "/v27.0/2345", "/v27.0/me"])
  assert.deepEqual(requests.map(req => new URL(req.url).searchParams.get("fields")), ["id,name,tasks", "id,access_token", "id,name"])
  for (const [i, req] of requests.entries()) {
    const token = i === 2 ? page : user
    const url = new URL(req.url)
    assert.equal(req.method, "GET")
    assert.equal(req.redirect, "manual")
    assert.equal(req.cache, "no-store")
    assert.equal(req.credentials, "omit")
    assert.equal(req.headers.get("authorization"), "Bearer " + token)
    assert.equal(url.searchParams.get("appsecret_proof"), createHmac("sha256", config.appSecret).update(token).digest("hex"))
    assert.equal(url.origin, "https://graph.facebook.com")
    for (const value of [user, page, config.appSecret]) assert.ok(!req.url.includes(value))
  }
})

test("reject removed grants, ambiguous Pages, absent tokens, different Page tokens and changed identities", async () => {
  for (const responses of [
    [{ data: [] }], [{ data: [selected, selected] }], [listing, { ...grant, id: "1" }],
    [listing, { id: selected.id }], [listing, { ...grant, access_token: user }],
    [listing, grant, { ...identity, id: "1" }], [listing, grant, { ...identity, name: "renamed" }],
  ]) {
    const { client, requests } = fixture(...responses)
    await assert.rejects(client.verifyPage(user, selected.id), MetaGraphError)
    assert.equal(requests.length, responses.length)
  }
  const { client, requests } = fixture()
  await assert.rejects(client.verifyPage(user, "../feed"), MetaGraphError)
  await assert.rejects(client.pages(user + "\r\n"), MetaGraphError)
  assert.equal(requests.length, 0)
})

test("bounded responses, repeated cursors, too many pages and malformed task fields fail closed", async () => {
  const cursor = (after: string) => ({ data: [], paging: { next: "https://example.invalid", cursors: { after } } })
  for (const responses of [
    [cursor("a"), cursor("a")], [cursor("")], Array.from({ length: 10 }, (_, i) => cursor("c" + i)),
    [{ data: [{ ...selected, tasks: [{ token: page }] }] }], [{ data: Array(101).fill(selected) }],
    [{ data: [], extra: "a".repeat(256 * 1024) }],
    [new Response("{}", { headers: { "Content-Length": "999999999" } })],
  ]) {
    const { client, requests } = fixture(...responses)
    await assert.rejects(client.pages(user), MetaGraphError)
    assert.equal(requests.length, responses.length)
  }
})

test("provider errors, transport failures and redirects cannot disclose authorization data or trigger another exchange", async () => {
  const privateValue = [config.appSecret, user, page, "single-use-code"].join(" ")
  for (const response of [new Error(privateValue), new Response(privateValue),
    new Response(privateValue, { status: 401 }), Response.redirect("https://foreign.invalid"),
    { access_token: user, error: { message: privateValue } }, { access_token: user, token_type: "other" }]) {
    const { client, requests } = fixture(response)
    await assert.rejects(client.exchange("single-use-code"), (error: unknown) => {
      assert.ok(error instanceof MetaGraphError)
      for (const value of privateValue.split(" ")) assert.ok(!(error.stack + JSON.stringify(error)).includes(value))
      assert.equal(error.cause, undefined)
      return true
    })
    assert.equal(requests.length, 1)
  }
})

const rights={data:["pages_read_engagement","pages_show_list"].map(permission=>({permission,status:"granted"}))}
const empty={data:[]}
const owned={...grant,name:selected.name}
test("An empty list permits only a pinned Page with confirmed scopes and a matching independent Page proof",async()=>{
  const {client,requests}=fixture(empty,rights,owned,identity,empty,rights,owned,identity)
  const page=await client.trialPage(user,selected.id)
  assert.deepEqual(page,{id:selected.id,name:selected.name,tasks:[]})
  assert.deepEqual(await client.verifyPage(user,selected.id,true),page)
  assert.deepEqual(requests.map(r=>new URL(r.url).pathname.slice(7)),["me/accounts","me/permissions",selected.id,"me","me/accounts","me/permissions",selected.id,"me"])
  assert.ok(requests.every(r=>r.method==="GET"))
})
test("The pinned Page cannot be proven by a public name, a different Page, revoked permissions or a mismatched token",async()=>{
  for(const response of [[empty,{data:[rights.data[0]]}],[empty,rights,{id:selected.id,name:selected.name}],
    [empty,rights,{...owned,access_token:user}],[empty,rights,owned,{id:"45",name:selected.name}],
    [empty,rights,owned,{...identity,name:"Changed"}]]){
    const {client,requests}=fixture(...response)
    await assert.rejects(client.trialPage(user,selected.id), MetaGraphError)
    assert.equal(requests.length,response.length)
  }
  const {client,requests}=fixture(listing,listing)
  assert.equal(await client.trialPage(user,"789"),null)
  await assert.rejects(client.verifyPage(user,"789",true),MetaGraphError)
  assert.equal(requests.length,2)
})

const businessRights = {data:[...rights.data,{permission:"business_management",status:"granted"}]}
const portfolio = {data:[{id:selected.id,name:selected.name}]}

function discovery(...responses: unknown[]) {
  const requests: Request[]=[]
  const client=createMetaClient({...config,businessId:"654321"}, async (url,init)=>{
    requests.push(new Request(url,init))
    return Response.json(responses.shift()??{})
  })
  return {client,requests}
}
test("Business discovery checks both lists twice; only the selected Page gets a credential",async()=>{
  const first={data:[{id:"98",name:"different"}],paging:{next:"ignore",cursors:{after:"next"}}}
  const {client,requests}=discovery(businessRights,listing,first,portfolio,businessRights,listing,portfolio,grant,identity)
  assert.deepEqual(await client.trialPage(user,selected.id),selected)
  assert.deepEqual(await client.verifyPage(user,selected.id),selected)
  assert.deepEqual(requests.map(r=>new URL(r.url).pathname.slice(7)),[
    "me/permissions","me/accounts","654321/owned_pages","654321/owned_pages",
    "me/permissions","me/accounts","654321/owned_pages",selected.id,"me",
  ])
  assert.ok(requests.every(r=>r.method==="GET"&&new URL(r.url).hostname==="graph.facebook.com"))
  assert.equal(new URL(requests[3]!.url).searchParams.get("after"),"next")
})
test("Business list can prove discovery when the user list is empty, but never proves Page identity alone",async()=>{
  const {client}=discovery(businessRights,empty,portfolio,businessRights,empty,portfolio,grant,identity)
  assert.deepEqual(await client.trialPage(user,selected.id),{...selected,tasks:[]})
  assert.deepEqual(await client.verifyPage(user,selected.id),{...selected,tasks:[]})
  const noCredential=discovery(businessRights,empty,portfolio,{id:selected.id})
  await assert.rejects(noCredential.client.verifyPage(user,selected.id),MetaGraphError)
})
test("No direct known-ID fallback for missing, conflicting or unowned business assets",async()=>{
  for(const responses of [
    [rights], [{data:[...businessRights.data,...rights.data]}],
    [businessRights,empty,empty], [businessRights,listing,empty],
    [businessRights,listing,{data:[{id:"777",name:selected.name}]}],
    [businessRights,listing,{data:[{id:selected.id,name:"different"}]}],
    [businessRights,empty,{data:[{id:"777",name:selected.name}]}],
    [businessRights,empty,{data:[...portfolio.data,...portfolio.data]}],
  ]){
    const {client,requests}=discovery(...responses)
    await assert.rejects(client.verifyPage(user,selected.id,true),MetaGraphError)
    assert.ok(requests.every(r=>!new URL(r.url).pathname.endsWith("/"+selected.id)))
  }
  assert.throws(()=>createMetaClient({...config,businessId:"../me"}),MetaGraphError)
})
