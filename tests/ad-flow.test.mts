import assert from "node:assert/strict"
import test from "node:test"
import { adConfigId, adGrant } from "../src/infrastructure/meta/ad-config"
import { callbackPath, metaOrigin, type Pilot } from "../src/infrastructure/meta/pilot"
import type { AdAttempts, AdConnection } from "../src/infrastructure/postgres/ad-attempts"
import { adFlow, adReturn } from "../src/infrastructure/web/ad-flow"
import { adCookie, adPanel, adResultCookie, readAdResult, selectedAd } from "../src/infrastructure/web/ad-view"

const session = "test-session"
const business = "4568349533377368"
const other = "2956711234714981"
const state = "ad_" + "z".repeat(40)
const pilot: Pilot = {
  ownerId: "owner", brandId: "brand", pageId: "33", connectedPage: { id: "33", name: "Page" },
  key: Buffer.alloc(32, 1).toString("base64"),
  graph: { appId: "1717116366864383", configId: "1133523323058693", businessId: business,
    version: "v27.0", redirectUri: metaOrigin + callbackPath, appSecret: "test-secret" },
}
const grant = adGrant(pilot, session)!
const form = new URLSearchParams({ action: "ads_read", csrf: grant.csrf }).toString()
const post = (body = form, origin = metaOrigin, href = grant.href, type = "application/x-www-form-urlencoded") =>
  new Request(metaOrigin + href, { method: "POST", body, headers: { origin, "content-type": type } })
const callback = (params = "code=test-code", method = "GET") =>
  new Request(metaOrigin + callbackPath + "?state=" + state + "&" + params, { method })
const first = { id: "act_9007199254740993", name: "ანგარიში", currency: "GEL",
  timezone_name: "Asia/Tbilisi", account_status: 1, business: { id: business } }
const unrelated = { ...first, id: "act_123456", name: "foreign-account", business: { id: other } }
const unknown = { ...first, id: "act_345678", name: "unknown-account", business: null }

function fixture(...results: unknown[]) {
  let pending = false
  const expected = { ownerId: pilot.ownerId, brandId: pilot.brandId, sessionId: session, review: false }
  const calls: string[] = []
  let linked: AdConnection | null = null
  let current = "", serial = 0
  const checkScope = (...args: unknown[]) => assert.deepEqual(args.slice(0,3), [expected, pilot.pageId, business])
  const attempts: Pick<AdAttempts, "start" | "consume" | "connection" | "offer" | "bind" | "recheck" | "disconnect"> = {
    async connection(...args) { checkScope(...args); return linked },
    async offer(...args) {
      checkScope(...args)
      assert.equal(args[3], state)
      current = String(++serial).padStart(43, "z")
      return current
    },
    async bind(...args) {
      checkScope(...args)
      const [,,, nonce, account] = args
      if (!nonce || current !== nonce || linked || account.businessId !== business || account.status !== 1) return false
      current = ""
      linked = { ...account, businessId: business, status: 1, revision: "revision-" + serial, connectedAt: new Date().toISOString() }
      return true
    },
    async recheck(...args) {
      checkScope(...args)
      const [,,,nonce,revision,account] = args
      if (!linked || !nonce || current !== nonce || revision !== linked.revision || account.id !== linked.id) return false
      current = ""
      linked = { ...linked, name: account.name }
      return true
    },
    async disconnect(...args) {
      checkScope(...args)
      if (!linked || args[3] !== linked.revision) return false
      current = ""
      linked = null
      return true
    },
    async start(...args) {
      assert.deepEqual(args, [expected, pilot.pageId, business])
      calls.push("start")
      current = ""
      pending = true
      return state
    },
    async consume(...args) {
      assert.deepEqual(args, [expected, state, pilot.pageId, business])
      calls.push("consume")
      if (!pending) return false
      pending = false
      return true
    },
  }
  const transport: typeof fetch = async (url, options) => {
    calls.push(options?.method + " " + new URL(String(url)).pathname)
    const result = results.shift()
    if (result instanceof Error) throw result
    return result instanceof Response ? result : Response.json(result ?? {})
  }
  const run = (request: Request) => adFlow(request, pilot, session, attempts, transport)
  const finish = async (params?: string) => {
    assert.equal((await run(post())).status, 200)
    const res = await run(callback(params))
    assert.equal(res.status, 303)
    assert.equal(res.headers.get("location"), adReturn)
    assert.equal(res.headers.get("cache-control"), "private, no-store")
    assert.equal(res.headers.get("referrer-policy"), "no-referrer")
    const cookie = res.headers.get("set-cookie")!
    assert.ok(cookie.startsWith(adCookie + "="))
    assert.match(cookie, /; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=180$/)
    assert.doesNotMatch(cookie, /test-token|test-code|test-secret|foreign-account|unknown-account/)
    return readAdResult(pilot, session, receipt(cookie))
  }
  const panel = async (value?: string) => (await adPanel(attempts, pilot, session, value))!
  const inspect = async (params?: string) => {
    assert.equal((await run(post())).status, 200)
    const response = await run(callback(params))
    assert.equal(response.status, 303)
    const value = receipt(response.headers.get("set-cookie")!)
    return { value, view: await panel(value) }
  }
  const submit = async (proof: string, value = "", action = "ads_link") => {
    const request = post(new URLSearchParams({action, proof, csrf: grant.csrf}).toString())
    if (value) request.headers.set("cookie", adCookie + "=" + value)
    const res = await run(request)
    assert.equal(res.status, 303)
    assert.equal(res.headers.get("location"), adReturn)
    return panel(receipt(res.headers.get("set-cookie")!))
  }
  return { run, calls, finish, inspect, panel, submit, saved: () => linked }
}
const receipt = (cookie: string) => cookie.split(";")[0]!.slice(adCookie.length + 1)
const token = { access_token: "test-token" }
const owned = "GET /v27.0/" + business + "/owned_ad_accounts"
const grants = { data: [{ permission: "ads_read", status: "granted" }] }
const unsupported = () => Response.json({ error: { code: 100, error_subcode: 33 } }, { status: 400 })

test("only connected Pages in either of the two pilot portfolios get an ad grant", () => {
  for (const businessId of [business, other]) {
    const g = adGrant({ ...pilot, graph: { ...pilot.graph, businessId } }, session)
    assert.ok(g)
    assert.equal(new URL(g.settings).searchParams.get("business_id"), businessId)
    assert.equal(g.billing,"https://business.facebook.com/latest/billing_hub?business_id="+businessId)
    assert.equal(g.settings,"https://business.facebook.com/latest/settings/ad_accounts/?business_id="+businessId)
    if (businessId === other) assert.notEqual(g.csrf, grant.csrf)
  }
  assert.equal(adGrant(pilot, ""), null)
  const unlinked = { ...pilot }
  delete unlinked.connectedPage
  const unassigned = { ...pilot.graph }
  delete unassigned.businessId
  assert.equal(adGrant(unlinked, session), null)
  for (const change of [{ pageId: "42" }, { pageId: "" },
    { graph: { ...pilot.graph, appId: "123" } }, { graph: unassigned },
    { graph: { ...pilot.graph, businessId: "123" } }]) {
    assert.equal(adGrant({ ...pilot, ...change }, session), null)
  }
})

test("start accepts only the correct session proof, origin, action, brand and bounded form", async () => {
  const { run, calls } = fixture()
  for (const request of [
    new Request(metaOrigin + grant.href), post(form, "https://foreign.invalid"),
    post(form, metaOrigin, grant.href + "&panel=ads"), post(form, metaOrigin, grant.href + "2"),
    post(form, metaOrigin, grant.href, "text/plain"), post("action=ads_read"), post(form + "&action=ads_read"),
    post(form.replace("ads_read", "ads_management")), post(form + "&brand=foreign"),
    post(form.replace(grant.csrf, adGrant(pilot, "other-session")!.csrf)), post(form + "&".repeat(257)),
  ]) assert.equal((await run(request)).status, 403)
  assert.deepEqual(calls, [])
  const response = await run(post())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("cache-control"), "private, no-store")
  const { url } = await response.json()
  const login = new URL(url)
  assert.equal(login.origin + login.pathname, "https://www.facebook.com/v27.0/dialog/oauth")
  assert.deepEqual(Object.fromEntries(login.searchParams), {
    client_id: pilot.graph.appId, config_id: adConfigId, state, redirect_uri: pilot.graph.redirectUri, response_type: "code",
  })
  assert.notEqual(adConfigId, pilot.graph.configId)
  assert.deepEqual(calls, ["start"])
})

test("callback rejects overridden routing, malformed states and replay before exchange", async () => {
  const { run, calls } = fixture()
  for (const request of [callback("code=x&state=" + state), callback("code=x&panel=ads"),
    callback("code=x&brand=elsewhere"), callback("code=x", "POST"),
    new Request(metaOrigin + callbackPath + "?state=short&code=x"),
    new Request(metaOrigin + callbackPath + "?state=" + "x".repeat(43) + "&code=x")]) {
    assert.equal((await run(request)).status, 403)
  }
  assert.deepEqual(calls, [])
  await run(post())
  assert.equal((await run(callback("error=access_denied"))).status, 303)
  const replay = await run(callback())
  assert.equal(replay.status, 403)
  assert.equal(replay.headers.has("set-cookie"), false)
  assert.deepEqual(calls, ["start", "consume", "consume"])
})

test("cancellation and invalid responses consume state without contacting Graph", async () => {
  for (const [params, kind] of [["error=access_denied&code=ignore", "cancelled"], ["error_reason=user_denied", "cancelled"],
    ["error=server_error", "failed"], ["error_description=test-secret&code=x", "failed"],
    ["code=", "failed"], ["code=x&code=y", "failed"], ["", "failed"]] as const) {
    const { finish, calls } = fixture()
    assert.deepEqual(await finish(params), { kind })
    assert.deepEqual(calls, ["start", "consume"])
  }
})

test("a complete owned inventory needs no profile lookup and never trusts a conflicting owner", async () => {
  const { finish, calls } = fixture(token, { data: [{ ...first, business: undefined }] })
  assert.deepEqual(await finish(), {kind:"matched",count:1,sample:[
    {name:first.name,last:"0993",active:true,currency:"GEL",timezone:"Asia/Tbilisi"},
  ]})
  assert.deepEqual(calls, ["start","consume","POST /v27.0/oauth/access_token",owned])
  assert.deepEqual(await fixture(token,{data:[first,unrelated]}).finish(),{kind:"failed"})
})

test("an empty portfolio requires a complete read and a confirmed ads grant",async()=>{
  const {finish,calls}=fixture(token,{data:[]},grants)
  assert.deepEqual(await finish(),{kind:"portfolioEmpty"})
  assert.deepEqual(calls,["start","consume","POST /v27.0/oauth/access_token",owned,"GET /v27.0/me/permissions"])
  for(const permissions of [{data:[]},{data:[{permission:"ads_read",status:"declined"}]},
    {data:[{permission:"business_management",status:"granted"}]}]){
    assert.deepEqual(await fixture(token,{data:[]},permissions).finish(),{kind:"portfolioAccess"})
  }
  for(const response of [{},{...grants,paging:{next:"https://foreign.invalid"}},new Error("test-token")]){
    assert.deepEqual(await fixture(token,{data:[]},response).finish(),{kind:"failed"})
  }
})

test("a permission error or partial read is never treated as an empty portfolio, no profile retry",async()=>{
  for(const code of [10,200]){
    const {finish,calls}=fixture(token,Response.json({error:{code}},{status:400}))
    assert.deepEqual(await finish(),{kind:"portfolioAccess"})
    assert.equal(calls.length,4)
  }
  const {finish,calls}=fixture(token,{data:[],paging:{next:"https://foreign.invalid",cursors:{after:"cursor"}}},unsupported())
  assert.deepEqual(await finish(),{kind:"failed"})
  assert.deepEqual(calls.slice(-2),[owned,owned])
})

test("if the portfolio edge is unavailable only verified profile matches are shown as partial", async () => {
  const long = "🍀".repeat(80)
  const { finish, calls } = fixture(token, unsupported(), { data: [unrelated, unknown, first,
    { ...first, id: "act_100002", name: long, account_status: 2 },
    { ...first, id: "act_100003" }, { ...first, id: "act_100004", name:long }] })
  const sample = { name: first.name, last: "0993", active: true, currency: "GEL", timezone: "Asia/Tbilisi" }
  assert.deepEqual(await finish(), { kind: "matched", partial:true, count: 4, sample: [
    sample, { ...sample, last: "0003" }, { ...sample, name: "🍀".repeat(60), last: "0004" },
  ] })
  assert.deepEqual(calls, ["start", "consume", "POST /v27.0/oauth/access_token", owned, "GET /v27.0/me/adaccounts"])
})

test("empty, unrelated and unverified inventories disclose no other account details", async () => {
  for (const data of [[], [unrelated], [unknown], [unrelated, unknown]]) {
    assert.deepEqual(await fixture(token, unsupported(), { data }).finish(), {kind:"portfolioUnavailable"})
  }
})

test("permissions, exchange, transport and malformed responses are never reported as empty", async () => {
  const denied = () => Response.json({ error: { code: 10, message: "ads_read test-secret" } }, { status: 403 })
  for (const [results, kind] of [[[denied()], "permissions"], [[token, denied()], "portfolioAccess"],
    [[{}], "failed"], [[new Error("test-secret")], "failed"], [[token, { data: [null] }], "failed"],
    [[token, new Response(null, { status: 503 })], "failed"]] as const) {
    assert.deepEqual(await fixture(...results).finish(), { kind })
  }
})

test("the receipt is authenticated, expires after 180 seconds and cannot move across connections", t => {
  const now = Date.now()
  const value = receipt(adResultCookie(pilot, session, { kind: "empty" }))
  assert.deepEqual(readAdResult(pilot, session, value), { kind: "empty" })
  for (const invalid of [undefined, "", "!".repeat(50), "x".repeat(3501), (value[0] === "x" ? "y" : "x") + value.slice(1)])
    assert.equal(readAdResult(pilot, session, invalid), null)
  assert.equal(readAdResult(pilot, "other", value), null)
  for (const change of [{ ownerId: "other" }, { brandId: "other" }, { pageId: "123" },
    { graph: { ...pilot.graph, businessId: other } }, { key: Buffer.alloc(32, 2).toString("base64") }])
    assert.equal(readAdResult({ ...pilot, ...change }, session, value), null)
  t.mock.method(Date, "now", () => now + 181000)
  assert.equal(readAdResult(pilot, session, value), null)
})

test("the cabinet distinguishes missing access, another business, cancellation and an empty result",async()=>{
  const {createElement}=await import("react")
  const {renderToStaticMarkup}=await import("react-dom/server")
  const {AdAccountCheck}=await import("../src/app/workspace/connections-client")
  function render(kind:"empty"|"permissions"|"different"|"cancelled"|"unknown"|"portfolioEmpty"|"portfolioAccess"|"portfolioUnavailable"|null){
    return renderToStaticMarkup(createElement(AdAccountCheck,{panel:{...grant,check:kind?{kind}:null},
      page:"A & B",disabled:false,busy:false,start(){throw Error("unexpected automatic check")}}))
  }
  assert.match(render(null),/სარეკლამო ანგარიშების შემოწმება/)
  assert.match(render(null),/თანხა არ დაიხარჯება/)
  assert.doesNotMatch(render("empty"),/Create a new ad account|billing_hub/)
  assert.match(render("portfolioEmpty"),/Create a new ad account/)
  assert.match(render("empty"),/business\.facebook\.com\/latest\/settings\/ad_accounts/)
  assert.match(render("permissions"),/ვადა გაუვიდა/)
  assert.match(render("cancelled"),/ისევ დაკავშირებულია/)
  assert.match(render("different"),/სხვა ბიზნესს/)
  assert.match(render("unknown"),/მფლობელი არ გვაჩვენა/)
  assert.match(render("portfolioEmpty"),/ხელმისაწვდომი სარეკლამო ანგარიში ვერ ვიპოვეთ/)
  assert.match(render("portfolioAccess"),/ნახვის უფლება არ მოგვცა/)
  assert.match(render("portfolioUnavailable"),/სია ვერ მოგვაწოდა/)
  for(const kind of ["permissions","different","unknown","cancelled","portfolioAccess","portfolioUnavailable"] as const){
    assert.doesNotMatch(render(kind),/Create a new ad account|billing_hub|ads_management|access_token/)
  }
})

test("only an explicit, current, signed choice can save a matched active account, even after an inactive one",async()=>{
  const second={...first,id:"act_200002",name:"Second"}
  const {run,inspect,panel,submit,saved,calls}=fixture(token,unsupported(),{data:[unrelated,unknown,
    {...first,id:"act_100001",account_status:2},first,second]})
  const {value,view}=await inspect()
  assert.equal(view.linked,null)
  assert.equal(saved(),null)
  assert.equal(view.choices.length,3)
  assert.equal(view.choices[0]!.proof,"")
  const proof=view.choices[2]!.proof
  assert.equal(proof.length,43)
  assert.doesNotMatch(JSON.stringify(view),/9007199254740993|200002|test-token|test-secret|foreign-account|unknown-account/)
  assert.equal(selectedAd(pilot,"other",value,proof),null)
  assert.equal(selectedAd({...pilot,brandId:"other"},session,value,proof),null)
  assert.equal(selectedAd({...pilot,pageId:"41"},session,value,proof),null)
  const body=new URLSearchParams({action:"ads_link",csrf:grant.csrf,proof}).toString()
  for(const request of [post(body+"&id=200002"),post(body.replace(grant.csrf,"a".repeat(43))),
    post(body,"https://untrusted.invalid"),post(body+"&proof="+proof),post(body.replace(proof,"200002"))]){
    request.headers.set("cookie",adCookie+"="+value)
    assert.equal((await run(request)).status,403)
  }
  for(const result of [await submit(proof),await submit("x".repeat(43),value),
    await submit(proof,value+"; "+adCookie+"="+value),await submit(proof,"!"+value)]){
    assert.equal(result.notice,"stale")
    assert.equal(result.linked,null)
  }
  const count=calls.length
  const savedView=await submit(proof,value)
  assert.equal(savedView.notice,"saved")
  assert.equal(savedView.linked?.last,"0002")
  assert.deepEqual(savedView.choices,[])
  assert.equal(calls.length,count)
  assert.equal(saved()?.id,"200002")
  assert.doesNotMatch(JSON.stringify(saved()),/token|secret|code|authorization|nonce/i)
  assert.deepEqual((await panel()).linked,savedView.linked)
  assert.equal((await submit(proof,value)).notice,"stale")
  assert.equal((await submit(view.choices[1]!.proof,value)).notice,"stale")
  assert.equal((await submit(proof,"","ads_unlink")).notice,"stale")
  const unlink=savedView.linked!.unlink
  assert.equal((await submit(unlink,"","ads_unlink")).notice,"removed")
  assert.equal((await panel()).linked,null)
  assert.equal((await submit(proof,value)).notice,"stale")
  assert.equal((await submit(unlink,"","ads_unlink")).notice,"stale")
})

test("cancel, missing account, inactive account and permissions errors never replace a saved account",async()=>{
  const replacement={...first,id:"act_200002"}
  const {inspect,submit,saved,panel}=fixture(token,{data:[first]}, token,{data:[replacement]},
    token,{data:[{...first,account_status:2}]},token,{data:[replacement,{...first,name:"Renamed"}]},
    token,unsupported(),{data:[replacement]},token,Response.json({error:{code:10}},{status:400}))
  const {view,value}=await inspect()
  await submit(view.choices[0]!.proof,value)
  const initial=saved()
  assert.equal((await inspect("error=access_denied")).view.check?.kind,"cancelled")
  for(let i=0;i<2;i++){
    const changed=(await inspect()).view
    assert.equal(changed.notice,"changed")
    assert.deepEqual(changed.choices,[])
    assert.deepEqual(saved(),initial)
  }
  const verified=(await inspect()).view
  assert.equal(verified.notice,"verified")
  assert.equal(verified.linked?.name,"Renamed")
  assert.equal((await inspect()).view.check?.kind,"portfolioUnavailable")
  assert.equal((await inspect()).view.check?.kind,"portfolioAccess")
  assert.equal((await panel()).linked?.name,"Renamed")
  assert.equal(saved()?.id,initial?.id)
})

test("expired, superseded and inactive choices have no authority to create a connection",async t=>{
  const {inspect,submit,saved}=fixture(token,{data:[{...first,account_status:2}]},token,{data:[first]},token,{data:[first]})
  assert.deepEqual((await inspect()).view.choices,[])
  const old=await inspect(),fresh=await inspect()
  assert.equal((await submit(old.view.choices[0]!.proof,old.value)).notice,"stale")
  assert.equal((await submit(old.view.choices[0]!.proof,fresh.value)).notice,"stale")
  const now=Date.now()
  t.mock.method(Date,"now",()=>now+181000)
  assert.equal((await submit(fresh.view.choices[0]!.proof,fresh.value)).notice,"stale")
  assert.equal(saved(),null)
})

test("a fourth active account has a usable proof after three inactive rows, including duplicate suffixes",async()=>{
  const inactive=[100993,200993,300993].map(id=>({...first,id:"act_"+id,name:"Inactive",account_status:2}))
  for(const partial of [false,true]){
    const inventory={data:[...inactive,first]}
    const flow=partial?fixture(token,unsupported(),inventory):fixture(token,inventory)
    const {view,value}=await flow.inspect()
    assert.equal(view.choices.length,3)
    assert.deepEqual(view.choices.map(row=>row.active),[true,false,false])
    assert.equal(view.choices[0]?.name,first.name)
    assert.equal(view.choices[0]?.last,"0993")
    assert.deepEqual(view.choices.slice(1).map(row=>row.proof),["",""])
    const result=await flow.submit(view.choices[0]!.proof,value)
    assert.equal(result.notice,"saved")
    assert.equal(flow.saved()?.id,"9007199254740993")
    assert.equal((await flow.panel()).billing,grant.billing)
    assert.doesNotMatch(JSON.stringify(result),/9007199254740993|access_token|test-token/)
  }
})
