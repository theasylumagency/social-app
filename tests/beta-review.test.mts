import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import { reviewGraph } from "../src/infrastructure/meta/review"
import { metaOrigin, callbackPath } from "../src/infrastructure/meta/pilot"
import { forgetReview, reviewRequest } from "../src/infrastructure/web/beta-review"

const config = {
  appId: "12345", appSecret: "app-secret-sentinel", configId: "23456",
  redirectUri: metaOrigin + callbackPath, businessId: "123", version: "v27.0",
}
const ownerPage = "124"
const reviewUrl = metaOrigin + "/api/meta/review"
const business = { id: "111", name: "My <Business>" }
const page = { id: "222", name: "Tea & Coffee" }
const token = "user-token-sentinel"
const pageToken = "page-token-sentinel"
const allowed = ["business_management", "pages_show_list", "pages_read_engagement"]
const discovery = [
  { data: allowed.map(permission => ({ permission, status: "granted" })) },
  { data: [business] }, { data: [page] }, { data: [page] },
]
const grant = { id: page.id, access_token: pageToken }
function fixture(...responses: unknown[]) {
  const outbound: Request[] = []
  const graph = reviewGraph(config, ownerPage, async (input, init) => {
    outbound.push(new Request(input, init))
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response instanceof Response ? response : Response.json(response)
  })
  const ctx = { graph, sessionId: randomBytes(16).toString("hex"), encryptionKey: randomBytes(32).toString("base64") }
  const run = (request: Request) => reviewRequest(request, ctx)
  const get = () => run(new Request(reviewUrl))
  const post = (body: string, origin: string = metaOrigin) => run(new Request(reviewUrl, {
    method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", origin },
  }))
  const start = async () => {
    const response = await post("action=start")
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.ok(body.includes("https://www.facebook.com/v27.0/dialog/oauth?"))
    assert.ok(body.includes("Continue to Facebook"))
    assert.ok(!body.includes(config.appSecret))
    const state = body.match(/state=(rv_[\w-]{40})"/)?.[1]
    assert.ok(state)
    return state
  }
  const callback = (state: string, query = "code=test-only-code") =>
    run(new Request(config.redirectUri + "?state=" + state + "&" + query))
  const choose = async () => {
    const state = await start()
    const response = await callback(state)
    assert.equal(response.status, 303)
    assert.equal(response.headers.get("location"), reviewUrl)
    assert.equal(response.headers.get("referrer-policy"), "no-referrer")
    assert.equal(response.headers.get("set-cookie"), null)
    const html = await (await get()).text()
    assert.ok(html.includes("My &lt;Business&gt;"))
    assert.ok(html.includes("Tea &amp; Coffee"))
    assert.ok(!html.includes(token) && !html.includes(config.appSecret))
    const choice = html.match(/name="choice" type="hidden" value="([\w-]{43})"/)?.[1]
    assert.ok(choice)
    return choice
  }
  return { ctx, get, post, start, callback, choose, outbound }
}

test("reviewer verifies a single business-owned Page without any owner binding, data writes or credential exposure", async () => {
  const f = fixture({ access_token: token }, ...discovery, ...discovery, grant, page)
  const home = await f.get()
  assert.equal(home.status, 200)
  assert.equal(home.headers.get("cache-control"), "private, no-store")
  const text = await home.text()
  assert.match(text, /Check Facebook access/)
  assert.match(text, /action="\/beta\/logout"/)
  assert.doesNotMatch(text, /The asylum Agency|\/cabinet|\/admin/)
  const choice = await f.choose()
  const payload = "action=confirm&choice=" + choice
  const [ok, replay] = await Promise.all([f.post(payload), f.post(payload)])
  assert.deepEqual([ok.status,replay.status].sort(), [200,400])
  const final = await (ok.status === 200 ? ok : replay).text()
  assert.match(final, /Page access verified/)
  assert.ok(!final.includes(token) && !final.includes(pageToken))
  assert.equal(f.outbound.length, 11)
  assert.equal(f.outbound[0]!.method, "POST")
  assert.equal(f.outbound[0]!.url, "https://graph.facebook.com/v27.0/oauth/access_token")
  const paths = ["/me/permissions", "/me/businesses", "/me/accounts", "/111/owned_pages"]
  assert.deepEqual(f.outbound.slice(1).map(req => new URL(req.url).pathname.slice(6)), [...paths, ...paths, "/222", "/me"])
  for (const [index, req] of f.outbound.slice(1).entries()) {
    assert.equal(req.method, "GET")
    assert.equal(req.redirect, "error")
    assert.equal(req.cache, "no-store")
    assert.equal(req.headers.get("authorization"), "Bearer " + (index === 9 ? pageToken : token))
    assert.ok(!req.url.includes(token) && !req.url.includes(pageToken))
    assert.equal(new URL(req.url).hostname, "graph.facebook.com")
  }
  assert.match(await (await f.get()).text(), /Check Facebook access/)
})

test("grants, single complete lists, owner separation and exact identity are mandatory", async () => {
  const bad = [
    [{ data: [] }],
    [discovery[0], { data: [{ ...business, id: config.businessId }] }],
    [discovery[0], { data: [business, business] }],
    [discovery[0], { data: [business], paging: { next: "https://invalid.local" } }],
    [...discovery.slice(0,2), { data: [] }],
    [...discovery.slice(0,2), { data: [{ ...page, id: ownerPage }] }],
    [...discovery.slice(0,2), { data: [page, page] }],
    [...discovery.slice(0,3), { data: [page, page] }],
    [...discovery.slice(0,3), { data: [{ ...page, name: "Other" }] }],
    [...discovery.slice(0,3), { data: [{ ...page, id: "99999" }] }],
    [new Response("x".repeat(65537))], [new Error(token)],
  ]
  for (const input of bad) {
    const f = fixture({ access_token: token }, ...input)
    const response = await f.callback(await f.start())
    assert.equal(response.status, 303)
    assert.ok(response.headers.get("location")?.startsWith(reviewUrl + "?issue="))
    assert.ok(!response.headers.get("location")?.includes(token))
    assert.ok(!f.outbound.some(req => /\/(123|124|222)(\/|\?)/.test(req.url)))
    assert.match(await (await f.get()).text(), /Check Facebook access/)
  }
})

test("callbacks are session-bound, single-use and strip codes from the displayed URL", async () => {
  const f = fixture(), other = fixture()
  const state = await f.start()
  for (const bad of [other.callback(state), f.callback(state, "state=" + state + "&code=code"), f.callback(state + "extra")]) {
    assert.equal((await bad).headers.get("location"), reviewUrl + "?issue=expired")
  }
  assert.equal((await f.callback(state, "error=access_denied")).headers.get("location"), reviewUrl + "?issue=cancelled")
  assert.equal((await f.callback(state)).headers.get("location"), reviewUrl + "?issue=expired")
  assert.equal(f.outbound.length + other.outbound.length, 0)
})

test("form actions require authenticated reviewer context, same origin and strict form data", async () => {
  const f = fixture()
  assert.equal((await reviewRequest(new Request(reviewUrl), { ...f.ctx, sessionId: "" })).status, 404)
  assert.equal((await reviewRequest(new Request(metaOrigin + "/api/meta/trial"), f.ctx)).status, 404)
  assert.equal((await f.post("action=start", "https://foreign.invalid")).status, 403)
  for (const body of ["action=start&business=111", "action=start&page=222", "action=start&action=start", "x".repeat(512)]) {
    assert.equal((await f.post(body)).status, 400)
  }
  assert.equal(f.outbound.length, 0)
})

test("confirmation repeats discovery and rejects changed asset or invalid Page token", async () => {
  for (const data of [
    [...discovery.slice(0,1), { data: [{ ...business, id: "777" }] }, ...discovery.slice(2)],
    [...discovery, { ...grant, access_token: token }],
    [...discovery, grant, { ...page, id: "999" }],
    [...discovery, grant, { ...page, name: "Other" }],
  ]) {
    const f = fixture({ access_token: token }, ...discovery, ...data)
    const choice = await f.choose()
    const payload = "action=confirm&choice=" + choice
    assert.equal((await f.post(payload)).status, 400)
    assert.equal((await f.post(payload)).status, 400)
  }
})

test("sign-out, expiry and cancel discard selections without asking Meta for Page access", async () => {
  for (const mode of ["cancel", "sign-out", "expiry"]) {
    const f = fixture({ access_token: token }, ...discovery)
    const choice = await f.choose()
    const body = "action=confirm&choice=" + choice
    assert.equal((await fixture().post(body)).status, 400)
    if (mode === "cancel") assert.equal((await f.post("action=cancel&choice=" + choice)).status, 200)
    if (mode === "sign-out") forgetReview(f.ctx.sessionId)
    const now = Date.now
    try {
      if (mode === "expiry") Date.now = () => now() + 301000
      assert.equal((await f.post(body)).status, 400)
    } finally { Date.now = now }
    assert.equal(f.outbound.length, 5)
  }
})
