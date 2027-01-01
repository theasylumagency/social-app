import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { listAdAccounts, listOwnedAdAccounts, verifyAdManagement, verifyAdsRead } from "../src/infrastructure/meta/ad-accounts"
import { MetaGraphError } from "../src/infrastructure/meta/graph"

const config = { appId: "991", appSecret: "private-fixture-secret", version: "v27.0" }
const token = "private-fixture-token"
const first = { id: "act_9007199254740993", name: "პირველი", currency: "GEL", timezone_name: "Asia/Tbilisi",
  account_status: 1, business: { id: "92", name: "Business" }, access_token: "ignore" }
const second = { ...first, id: "act_8", business: null, account_status: 2 }
const cursor = (after: string) => ({ cursors: { after }, next: "https://foreign.invalid/?access_token=redacted" })
const error = (code: number, message: string) => Response.json({ error: { code, message } }, { status: 400 })
const expected = (code: MetaGraphError["code"]) => (reason: unknown) => {
  assert.ok(reason instanceof MetaGraphError)
  assert.equal(reason.code, code)
  assert.equal(reason.cause, undefined)
  assert.doesNotMatch(String(reason.stack) + JSON.stringify(reason), /private-fixture|access_token|foreign.invalid|redacted/)
  return true
}
function fixture(...results: unknown[]) {
  const requests: Request[] = []
  const transport: typeof fetch = async (url, options) => {
    requests.push(new Request(url, options))
    const result = results.shift()
    if (result instanceof Error) throw result
    return result instanceof Response ? result : Response.json(result ?? {})
  }
  const list = () => listAdAccounts(config, token, AbortSignal.timeout(10_000), transport)
  const owned = (businessId: string) => listOwnedAdAccounts(config, token, businessId, AbortSignal.timeout(10_000), transport)
  return { requests, list, owned, transport }
}

test("ads reads only me/adaccounts, uses bearer and proof, preserves exact IDs and ignores Graph next URLs", async () => {
  const { requests, list } = fixture({ data: [first], paging: cursor("a+b/c==") }, { data: [second] })
  assert.deepEqual(await list(), [
    { id: "9007199254740993", name: first.name, currency: "GEL", timezone: "Asia/Tbilisi",
      status: 1, businessId: "92", businessName: "Business" },
    { id: "8", name: second.name, currency: "GEL", timezone: "Asia/Tbilisi",
      status: 2, businessId: null, businessName: null },
  ])
  assert.equal(requests.length, 2)
  for (const [i, req] of requests.entries()) {
    const url = new URL(req.url)
    assert.equal(url.origin + url.pathname, "https://graph.facebook.com/v27.0/me/adaccounts")
    assert.equal(req.method, "GET")
    assert.equal(req.redirect, "manual")
    assert.equal(req.cache, "no-store")
    assert.equal(req.credentials, "omit")
    assert.equal(req.headers.get("authorization"), "Bearer " + token)
    assert.doesNotMatch(req.url, /private-fixture|access_token|redacted/)
    assert.equal(url.searchParams.get("appsecret_proof"), createHmac("sha256", config.appSecret).update(token).digest("hex"))
    assert.equal(url.searchParams.get("after"), i ? "a+b/c==" : null)
    assert.equal(url.searchParams.get("limit"), "100")
    assert.equal(url.searchParams.get("fields"), "id,name,currency,timezone_name,account_status,business{id,name}")
  }
})

test("empty access and missing owners are explicit and do not prompt extra requests", async () => {
  const empty = fixture({ data: [] })
  assert.deepEqual(await empty.list(), [])
  assert.equal(empty.requests.length, 1)
  const absent = fixture({ data: [{ ...first, business: undefined }, { ...second, business: { id: "123" } }] })
  assert.deepEqual((await absent.list()).map(r => [r.businessId, r.businessName]), [[null, null], ["123", null]])
  assert.equal(absent.requests.length, 1)
})

test("a business-specific denial retries just that cursor with basic fields, once", async () => {
  const { requests, list } = fixture({ data: [first], paging: cursor("abc") },
    error(200, "Missing business_management permission"), { data: [second], paging: cursor("def") }, { data: [] })
  assert.deepEqual((await list()).map(r => r.businessId), ["92", null])
  const params = requests.map(r => new URL(r.url).searchParams)
  assert.deepEqual(params.map(p => p.get("after")), [null, "abc", "abc", "def"])
  assert.deepEqual(params.map(p => p.get("fields")!.includes("business")), [true, true, false, false])
  const exhausted = fixture(error(10, "Read business denied"), error(10, "Read business denied"))
  await assert.rejects(exhausted.list(), expected("permissions"))
  assert.equal(exhausted.requests.length, 2)
})

test("permission failures, revoked access and upstream failures never become empty discoveries or leak details", async () => {
  for (const [result, code] of [
    [error(200, "ads_read missing on business private-fixture"), "permissions"],
    [Response.json({ error: { message: token } }, { status: 403 }), "permissions"],
    [error(190, "business " + token), "denied"], [new Error(token), "unavailable"],
    [Response.redirect("https://foreign.invalid/" + token), "unavailable"],
    [new Response(token, { status: 503 }), "unavailable"],
    [new Response("not JSON " + token), "response"],
  ] as const) {
    const f = fixture(result)
    await assert.rejects(f.list(), expected(code))
    assert.equal(f.requests.length, 1)
  }
})

test("malformed records, ambiguous identities and partial pages fail closed", async () => {
  for (const bad of [{ id: "act_0" }, { id: "act_1/path" }, { id: 12 }, { account_id: "99" }, { name: "" },
    { name: "bad\nname" }, { account_status: "1" }, { currency: "US" }, { timezone_name: null },
    { business: { name: "ambiguous" } }, { business: { id: "0" } }, { business: { id: "6", name: 4 } }]) {
    await assert.rejects(fixture({ data: [{ ...first, ...bad }] }).list(), expected("response"))
  }
  for (const responses of [
    [{}], [{ data: Array(101).fill(first) }], [{ data: [], paging: cursor("") }],
    [{ data: [first], paging: cursor("a") }, { data: [first] }],
    [{ data: [first], paging: cursor("a") }, { data: [second], paging: cursor("a") }],
  ]) await assert.rejects(fixture(...responses).list(), expected("response"))
})

test("pagination count and response size are bounded, even without Content-Length", async () => {
  const many = fixture(...Array.from({ length: 10 }, (_, i) => ({ data: [], paging: cursor("c" + i) })))
  await assert.rejects(many.list(), expected("limit"))
  assert.equal(many.requests.length, 10)
  await assert.rejects(fixture({ data: [], extra: "x".repeat(256 * 1024) }).list(), expected("limit"))
  await assert.rejects(fixture(new Response("{}", { headers: { "Content-Length": "999999" } })).list(), expected("limit"))
})

test("an invalid version, missing credentials or cancellation do not send a request", async () => {
  const { transport, requests } = fixture()
  const signal = AbortSignal.timeout(10_000)
  await assert.rejects(listAdAccounts({ ...config, version: "v27.0/../me" }, token, signal, transport), expected("configuration"))
  await assert.rejects(listAdAccounts({ ...config, appSecret: "" }, token, signal, transport), expected("configuration"))
  await assert.rejects(listAdAccounts(config, token + "\n", signal, transport), expected("input"))
  await assert.rejects(listAdAccounts(config, token, AbortSignal.abort(new Error(token)), transport), expected("unavailable"))
  assert.equal(requests.length, 0)
})

test("owned accounts stay on the selected portfolio across cursors, without fetching personal accounts", async () => {
  const portfolio = "9007199254740995"
  const { requests, owned } = fixture({ data: [{ ...first, business: undefined }], paging: cursor("a+b/c==") }, { data: [second] })
  assert.deepEqual(await owned(portfolio), [
    { id: "9007199254740993", name: first.name, currency: "GEL", timezone: "Asia/Tbilisi",
      status: 1, businessId: portfolio, businessName: null },
    { id: "8", name: second.name, currency: "GEL", timezone: "Asia/Tbilisi",
      status: 2, businessId: portfolio, businessName: null },
  ])
  assert.equal(requests.length, 2)
  for (const [i, req] of requests.entries()) {
    const url = new URL(req.url)
    assert.equal(url.origin + url.pathname, "https://graph.facebook.com/v27.0/" + portfolio + "/owned_ad_accounts")
    assert.equal(req.method, "GET")
    assert.equal(req.redirect, "manual")
    assert.equal(req.cache, "no-store")
    assert.equal(req.credentials, "omit")
    assert.equal(req.headers.get("accept"), "application/json")
    assert.equal(req.headers.get("authorization"), "Bearer " + token)
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      fields: "id,name,currency,timezone_name,account_status", limit: "100",
      appsecret_proof: createHmac("sha256", config.appSecret).update(token).digest("hex"),
      ...(i ? { after: "a+b/c==" } : {}),
    })
    assert.doesNotMatch(req.url, /private-fixture|access_token|redacted/)
  }
})

test("invalid portfolio IDs never reach Graph and contradicting owners reject the entire list", async () => {
  const invalid = fixture()
  for (const id of ["", "0", "09", "-4", "1.0", " 92", "92\n", "9".repeat(33), "me", "act_92", "22/../me", "92?fields=id"]) {
    await assert.rejects(invalid.owned(id), expected("input"))
  }
  assert.equal(invalid.requests.length, 0)
  const conflicting = fixture({ data: [second], paging: cursor("ok") }, { data: [first] })
  await assert.rejects(conflicting.owned("91"), expected("mismatch"))
  assert.equal(conflicting.requests.length, 2)
  const same = fixture({ data: [first] })
  assert.equal((await same.owned("92"))[0]?.businessId, "92")
})

test("an empty portfolio, missing permissions, expired token and failed reads remain distinct without fallback", async () => {
  const empty = fixture({ data: [] }, { data: [first] })
  assert.deepEqual(await empty.owned("92"), [])
  assert.equal(empty.requests.length, 1)
  for (const [result, code] of [
    [error(10, "Read business denied " + token), "permissions"],
    [error(200, "Missing business_management permission " + token), "permissions"],
    [error(190, "Expired " + token), "denied"],
    [new Error(token), "unavailable"],
    [new Response(token, { status: 500 }), "unavailable"],
    [Response.redirect("https://foreign.invalid/" + token), "unavailable"],
    [new Response(token), "response"],
    [{ data: [{ ...second, currency: "invalid" }] }, "response"],
  ] as const) {
    const f = fixture(result, { data: [first] })
    await assert.rejects(f.owned("92"), expected(code))
    assert.equal(f.requests.length, 1)
    assert.equal(new URL(f.requests[0]!.url).pathname, "/v27.0/92/owned_ad_accounts")
  }
})

test("owned account lists reject missing or repeated cursors, duplicate accounts and excessive pagination", async () => {
  for (const responses of [
    [{ data: [], paging: { next: "https://foreign.invalid" } }],
    [{ data: [first], paging: cursor("x") }, { data: [second], paging: cursor("x") }],
    [{ data: [first], paging: cursor("x") }, { data: [first] }],
  ]) await assert.rejects(fixture(...responses).owned("92"), expected("response"))
  const many = fixture(...Array.from({ length: 10 }, (_, i) => ({ data: [], paging: cursor("c" + i) })))
  await assert.rejects(many.owned("92"), expected("limit"))
  assert.equal(many.requests.length, 10)
})

const saved = first.id.slice(4)
const grant = { is_valid: true, app_id: config.appId, expires_at: Math.floor(Date.now()/1000) + 3600, scopes: ["ads_management"] }
const granted = { data: grant }
const permitted = { id: first.id, account_status: 1 }
const adRole = { id: first.id, user_tasks: ["ADVERTISE"] }
const adOwner = { id: first.id, owner: "92" }
const check = (transport: typeof fetch) => verifyAdManagement(config, token, "92", saved, AbortSignal.timeout(5000), transport, transport)

test("the business probe uses separate credentials for app inspection and the exact saved account", async () => {
  const proof = createHmac("sha256", config.appSecret).update(token).digest("hex")
  for (const user_tasks of [["ADVERTISE"], ["ANALYZE", "MANAGE"]]) {
    const { transport, requests } = fixture(granted, permitted, { ...adRole, user_tasks, access_token: token }, adOwner)
    assert.equal(await check(transport), "verified")
    assert.equal(requests.length, 4)
    const inspect = requests[0]!
    for (const request of requests) {
      assert.equal(new URL(request.url).origin, "https://graph.facebook.com")
      assert.equal(request.method, "GET")
      assert.equal(request.body, null)
      assert.equal(request.headers.get("accept"), "application/json")
      assert.doesNotMatch(request.url, /private-fixture-secret|access_token|billing|adaccounts/)
    }
    const url = new URL(inspect.url)
    assert.equal(url.pathname, "/v27.0/debug_token")
    assert.deepEqual(Object.fromEntries(url.searchParams), { input_token: token })
    assert.equal(inspect.headers.get("authorization"), "Bearer " + config.appId + "|" + config.appSecret)
    assert.equal(inspect.headers.get("cache-control"), "no-store")
    const fields = ["id,account_status", "id,user_tasks", "id,owner"]
    for (const [index, account] of requests.slice(1).entries()) {
      assert.doesNotMatch(account.url, /private-fixture|input_token|business/)
      assert.equal(new URL(account.url).pathname, "/v27.0/" + first.id)
      assert.equal(account.cache, "no-store")
      assert.equal(account.credentials, "omit")
      assert.equal(account.redirect, "manual")
      assert.equal(account.headers.get("authorization"), "Bearer " + token)
      assert.deepEqual(Object.fromEntries(new URL(account.url).searchParams), {
        fields: fields[index], appsecret_proof: proof })
    }
  }
})

test("only an active same-app business grant with explicit ad management advances to the account", async () => {
  await assert.rejects(verifyAdsRead(config, token, AbortSignal.timeout(5000),
    fixture({data:[{permission:"ads_management",status:"granted"}]}).transport), expected("permissions"))
  for (const [result, outcome] of [
    [{ ...grant, scopes: [] }, "scope"], [{ ...grant, scopes: ["ads_read"] }, "scope"],
    [{ ...grant, scopes: ["ads_management","ads_management"] }, "scope"],
    [{ ...grant, app_id: "992" }, "invalid"], [{ ...grant, expires_at: 0 }, "invalid"],
    [{ ...grant, expires_at: 123 }, "invalid"], [{ ...grant, expires_at: "1999999999" }, "inspection"],
    [{ ...grant, is_valid: false }, "invalid"], [{ ...grant, error: { message: token } }, "invalid"],
    [{ ...grant, data_access_expires_at: 2 }, "invalid"], [{ ...grant, scopes: [false] }, "inspection"]
  ] as const) {
    const { transport, requests } = fixture({data:result}, permitted)
    assert.equal(await check(transport), outcome)
    assert.equal(requests.length, 1)
  }
  for (const result of [{ data: [] }, {data:[{permission:"ads_management",status:"granted"}]},
    error(190, token), error(200, token), Response.json({}, { status: 403 }),
    { ...granted, paging: cursor("secret") }, { ...granted, error: {} }, new Error(token),
    new Response(token), Response.redirect("https://foreign.invalid/" + token)]) {
    const { transport, requests } = fixture(result, permitted)
    assert.equal(await check(transport), "inspection")
    assert.equal(requests.length, 1)
  }
})

test("explicit granular targets must identify just the saved ad account without rounding", async () => {
  for (const target_ids of [[saved], ["act_"+saved], [], ["other"], [saved,"1"], [Number(saved)], [null], saved]) {
    const granular_scopes = [{ scope: "ads_management", target_ids }]
    const { transport, requests } = fixture({data:{...grant,granular_scopes}}, permitted, adRole, adOwner)
    const valid = Array.isArray(target_ids) && target_ids.length === 1 && typeof target_ids[0] === "string" &&
      (target_ids[0] === saved || target_ids[0] === "act_"+saved)
    assert.equal(await check(transport), valid ? "verified" : "asset")
    assert.equal(requests.length, valid ? 4 : 1)
  }
})

test("a mismatched or inactive account and a read-only task set never authorize management", async () => {
  for (const updates of [{ id: "act_9007199254740992" }, { business: { id: "93" } }, { account_id: "42" },
    { account_status: 0 }, { account_status: 2 }]) {
    const { transport, requests } = fixture(granted, { ...permitted, ...updates }, permitted)
    assert.equal(await check(transport), "account")
    assert.equal(requests.length, 2)
  }
  for (const user_tasks of [[], ["ANALYZE"], ["DRAFT", "AA_ANALYZE"], ["ADVERTISE_ONLY"]]) {
    assert.equal(await check(fixture(granted, permitted, { ...adRole, user_tasks }).transport), "task")
  }
})

test("the management grant cannot mask missing ownership or an unreadable task list", async () => {
  for (const owner of [null, undefined]) {
    assert.equal(await check(fixture(granted, permitted, adRole, { ...adOwner, owner }).transport), "owner")
  }
  for (const owner of ["93", 92, "092", "92 ", "92x", ""]) {
    assert.equal(await check(fixture(granted, permitted, adRole, { ...adOwner, owner }).transport), "account")
  }
  for (const user_tasks of [null, "MANAGE", ["ADVERTISE", false], ["MANAGE", "invalid"], Array(65).fill("ADVERTISE")]) {
    assert.equal(await check(fixture(granted, permitted, { ...adRole, user_tasks }).transport), "tasks")
  }
})

test("each status, role and ownership response must concern the same pinned account", async () => {
  for (const [stage, original] of [permitted, adRole, adOwner].entries()) {
    for (const changes of [{ id:"act_9" }, { account_id:"7" }, { account_status:2 }, { business:{id:"OTHER"} }]) {
      const sequence = [permitted, adRole, adOwner].slice(0,stage)
      const {transport,requests}=fixture(granted,...sequence,{...original,...changes},adOwner)
      assert.equal(await check(transport),"account")
      assert.equal(requests.length,stage+2)
    }
  }
})

test("field errors stop at their own stage and never disclose Graph messages or broaden access", async () => {
  for (const [code, expected] of [[200,"accountAccess"],[100,"accountObject"],[10,"accountFeature"]] as const) {
    for (const [stage, outcome] of [expected,"tasks","owner"].entries()) {
      const sequence = [permitted, adRole].slice(0,stage)
      const {transport,requests}=fixture(granted,...sequence,error(code,token),adOwner)
      assert.equal(await check(transport),outcome)
      assert.equal(requests.length,stage+2)
      assert.equal(await check(fixture(granted,...sequence,error(190, token)).transport), "invalid")
    }
  }
  const partials = [{ paging: cursor("secret") }, { error: { message: token } }, { extra: "x".repeat(256 * 1024) }]
  for (const result of [...partials.map(p => ({ ...permitted, ...p })), {}, { id:first.id }, new Error(token),
    new Response(token, { status: 502 }), Response.redirect("https://foreign.invalid/" + token),
    Response.json(permitted, { headers: { "content-length": "999999" } })]) {
    const { transport, requests } = fixture(granted, result, adRole, adOwner)
    assert.equal(await check(transport), "inconclusive")
    assert.equal(requests.length, 2)
  }
})

test("management validates both IDs before any request and stops on cancellation", async () => {
  const { transport, requests } = fixture(granted, permitted)
  const signal = AbortSignal.timeout(5000)
  for (const bad of ["", "0", "092", "act_92", "1?fields=id", "1/../me", "92\n", "1".repeat(33)]) {
    assert.equal(await verifyAdManagement(config, token, bad, saved, signal, transport), "inconclusive")
    assert.equal(await verifyAdManagement(config, token, "92", bad, signal, transport), "inconclusive")
  }
  assert.equal(await verifyAdManagement({ ...config, version: "v27.0/../me" }, token, "92", saved, signal, transport), "inconclusive")
  assert.equal(await verifyAdManagement(config, "", "92", saved, signal, transport), "inconclusive")
  assert.equal(await verifyAdManagement(config, token, "92", saved, AbortSignal.abort(), transport), "inconclusive")
  assert.equal(requests.length, 0)
  const controller = new AbortController()
  assert.equal(await verifyAdManagement(config, token, "92", saved, controller.signal, transport, async (...args) => {
    const response = await transport(...args)
    controller.abort(new Error(token))
    return response
  }), "inconclusive")
  assert.equal(requests.length, 1)
})
