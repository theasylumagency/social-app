import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { listAdAccounts } from "../src/infrastructure/meta/ad-accounts"
import { MetaGraphError } from "../src/infrastructure/meta/graph"

const config = { appSecret: "private-fixture-secret", version: "v27.0" }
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
  return { requests, list, transport }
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
