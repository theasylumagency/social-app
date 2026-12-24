import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { createFacebook, FacebookError, type FacebookPage } from "../src/infrastructure/meta/facebook"
import type { MetaConfig } from "../src/infrastructure/meta/graph"

const config: MetaConfig = { appId: "112", appSecret: "test-only-secret", configId: "664", businessId: "990",
  version: "v27.0", redirectUri: "https://app.unda.pro/api/meta/callback" }
const scope = { pageId: "123", businessId: "990", review: false }
const page: FacebookPage = { id: "123", name: "უნდა", businessId: "990", businessName: "Owner" }
const who = { id: page.id, name: page.name }
const owner = { id: page.businessId, name: page.businessName }
const postId = "123_789"
const post = { id: postId, permalink_url: "https://www.facebook.com/brand/posts/789?tracking=no", is_published: true }
const token = "test-only-private-page"
const user = "test-only-private-user"
const capabilities = ["business_management", "pages_show_list", "pages_read_engagement", "pages_manage_posts"]
const granted = (...all: string[]) => ({ data: all.map(permission => ({ permission, status: "granted" })) })
const grants = granted(...capabilities, "read_insights")
const task = { ...who, tasks: ["CREATE_CONTENT", "ANALYZE"] }
const assets = [grants, { data: [owner] }, { data: [task] }, { data: [who] }]
const png = { mime: "image/png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") }

function fixture(...responses: unknown[]) {
  const calls: Request[] = []
  const fb = createFacebook(config, async (url, init) => {
    calls.push(new Request(url, init))
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next ?? {})
  })
  return { fb, calls }
}
const failure = (kind: FacebookError["kind"]) => (e: unknown) =>
  e instanceof FacebookError && e.kind === kind && ![token, user, config.appSecret].some(raw => String(e).includes(raw))
const rejected = (code: number, status = 400) => Response.json({ error: { code, message: token } }, { status })
const path = (call: Request) => new URL(call.url).pathname.replace("/v27.0/", "")

test("Business OAuth: exact callback and config, server-only code and long-lived access token exchanges", async () => {
  const { fb, calls } = fixture({ access_token: "short-secret", expires_in: 3600 }, { access_token: user, expires_in: 5100000 })
  const state = "fb_" + "x".repeat(40)
  const link = new URL(fb.loginUrl(state))
  assert.equal(link.origin + link.pathname, "https://www.facebook.com/v27.0/dialog/oauth")
  assert.deepEqual(Object.fromEntries(link.searchParams), {
    client_id: config.appId, config_id: config.configId, redirect_uri: config.redirectUri, response_type: "code", state,
  })
  assert.throws(() => fb.loginUrl("invalid"), failure("input"))
  assert.throws(() => createFacebook({ ...config, redirectUri: "https://bad.test/" }), failure("configuration"))
  assert.throws(() => createFacebook({ ...config, version: "v27.0/../" }), failure("configuration"))
  assert.equal(await fb.exchange("test-code"), user)
  assert.equal(calls.length, 2)
  for (const [i, request] of calls.entries()) {
    assert.equal(request.url, "https://graph.facebook.com/v27.0/oauth/access_token")
    assert.equal(request.method, "POST")
    assert.equal(request.headers.has("Authorization"), false)
    assert.equal(request.cache, "no-store")
    assert.equal(request.redirect, "error")
    const body = new URLSearchParams(await request.text())
    assert.equal(body.get("client_secret"), config.appSecret)
    assert.equal(body.get("grant_type"), i ? "fb_exchange_token" : "authorization_code")
    assert.equal(body.get(i ? "fb_exchange_token" : "code"), i ? "short-secret" : "test-code")
  }
  const full = fixture({ access_token: user, expires_in: 5100000 })
  assert.equal(await full.fb.exchange("second-code"), user)
  assert.equal(full.calls.length, 1)
  await assert.rejects(fixture({ access_token: user }, rejected(190)).fb.exchange("bad"), failure("expired"))
})

test("rechecks owner-scoped lists at confirmation and accepts only the selected Page token", async () => {
  const { fb, calls } = fixture(...assets, ...assets, { id: page.id, access_token: token }, who)
  const discovered = await fb.discoverWithPermissions(user, scope)
  assert.deepEqual(discovered, { pages: [page], readInsights: true })
  assert.deepEqual(await fb.connect(user, page, scope), { page, token, readInsights: true })
  const sequence = ["me/permissions", "me/businesses", "me/accounts", "990/owned_pages"]
  assert.deepEqual(calls.map(path), [...sequence, ...sequence, page.id, "me"])
  for (const [i, request] of calls.entries()) {
    const credential = i === calls.length - 1 ? token : user
    const url = new URL(request.url)
    assert.equal(request.method, "GET")
    assert.equal(request.redirect, "error")
    assert.equal(request.credentials, "omit")
    assert.equal(request.cache, "no-store")
    assert.equal(request.headers.get("authorization"), "Bearer " + credential)
    assert.equal(url.origin, "https://graph.facebook.com")
    assert.equal(url.searchParams.get("appsecret_proof"), createHmac("sha256", config.appSecret).update(credential).digest("hex"))
    assert.ok(!request.url.includes(credential))
    assert.equal(url.searchParams.get("fields")?.includes("access_token"), path(request) === page.id)
  }
  assert.deepEqual(await fixture(granted(...capabilities), ...assets.slice(1)).fb.discoverWithPermissions(user, scope),
    { pages: [page], readInsights: false })
})

test("reviewers see their own publishable Pages, never the pilot's assets, and pagination follows cursors only", async () => {
  const review = { ...scope, review: true }
  const a = { id: "456", name: "Test A" }, b = { id: "457", name: "Test B" }
  const other = { id: "995", name: "Independent" }
  const personal = [task, ...[a, b].map(row => ({ ...row, tasks: ["CREATE_CONTENT"] }))]
  const { fb, calls } = fixture(grants, { data: [owner, other] }, { data: personal },
    { data: [who, a], paging: { next: "https://example.invalid/secret", cursors: { after: "more==" } } }, { data: [b] })
  assert.deepEqual(await fb.discover(user, review), [a,b].map(item => ({ ...item, businessId: other.id, businessName: other.name })))
  assert.deepEqual(calls.map(path).slice(3), ["995/owned_pages", "995/owned_pages"])
  assert.equal(new URL(calls[4]!.url).searchParams.get("after"), "more==")
  await assert.rejects(fixture(...assets).fb.discover(user, review), failure("empty"))
  await assert.rejects(fixture(...assets).fb.discover(user, { ...scope, businessId: "998" }), failure("configuration"))
  await assert.rejects(fixture(grants, { data: [other] }).fb.discover(user, scope), failure("empty"))
})

test("empty personal list requires this user's matching business assignment, publishing task and ownership", async () => {
  const personalEmpty = [grants, { data: [owner] }, { data: [] }]
  const account = { id: "987", business: { id: owner.id } }
  const foreign = { id: "543", business: { id: "765" } }
  const businessOnly = [...personalEmpty, { data: [account, foreign] }]
  const { fb, calls } = fixture(...businessOnly, { data: [task] }, { data: [who] })
  assert.deepEqual(await fb.discover(user, scope), [page])
  assert.deepEqual(calls.map(path), ["me/permissions", "me/businesses", "me/accounts", "me/business_users",
    "987/assigned_pages", "990/owned_pages"])
  assert.ok(calls.every(r => !r.url.includes("access_token")))
  await assert.rejects(fixture(...personalEmpty, { data: [foreign] }).fb.discover(user, scope), failure("empty"))
  await assert.rejects(fixture(...personalEmpty, { data: [account, account] }).fb.discover(user, scope), failure("mismatch"))
  await assert.rejects(fixture(...businessOnly, { data: [{ ...who, permitted_tasks: ["CREATE_CONTENT"] }] })
    .fb.discover(user, scope), failure("permissions"))
  await assert.rejects(fixture(...businessOnly, { data: [task] }, { data: [] }).fb.discover(user, scope), failure("empty"))
})

test("changed or revoked grants, missing CREATE_CONTENT, wrong ownership or credential cannot bind a Page", async () => {
  for (const p of capabilities) {
    const { fb, calls } = fixture(granted(...capabilities.filter(x => x !== p)))
    await assert.rejects(fb.connect(user, page, scope), failure("permissions"))
    assert.equal(calls.length, 1)
  }
  await assert.rejects(fixture(grants, { data: [owner] }, { data: [{ ...task, tasks: ["ANALYZE"] }] })
    .fb.discover(user, scope), failure("permissions"))
  await assert.rejects(fixture(...assets.slice(0,3), { data: [] }).fb.connect(user, page, scope), failure("empty"))
  await assert.rejects(fixture(...assets).fb.connect(user, { ...page, name: "Other" }, scope), failure("mismatch"))
  await assert.rejects(fixture(...assets, { id: page.id, access_token: user }).fb.connect(user, page, scope), failure("mismatch"))
  await assert.rejects(fixture(...assets, { id: page.id, access_token: token }, owner).fb.connect(user, page, scope), failure("mismatch"))
})

test("text and photo use one explicit Page write after identity check, and use the post receipt rather than photo ID", async () => {
  const message = "ტესტი 🧑‍🌾 & + #1"
  const { fb, calls } = fixture(who, { id: postId }, who, { id: "300", post_id: postId })
  assert.equal(await fb.publish(token, page, message), postId)
  assert.equal(await fb.publish(token, page, message, png), postId)
  assert.deepEqual(calls.map(c => c.method + " " + path(c)), ["GET me", "POST 123/feed", "GET me", "POST 123/photos"])
  for (const c of calls) {
    assert.equal(c.headers.get("authorization"), "Bearer " + token)
    assert.ok(!c.url.includes(token))
  }
  assert.deepEqual(Object.fromEntries(await calls[1]!.formData()), { message, published: "true" })
  const attachment = await calls[3]!.formData()
  assert.equal(attachment.get("caption"), message)
  assert.equal(attachment.get("published"), "true")
  const file = attachment.get("source")
  assert.ok(file instanceof Blob && file.type === "image/png")
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png.bytes)
})

test("invalid uploads and messages or mismatched identities never trigger a write", async () => {
  const { fb, calls } = fixture({ ...who, id: "321" })
  await assert.rejects(fb.publish(token, page, "  "), failure("input"))
  await assert.rejects(fb.publish(token, page, "text", { ...png, mime: "image/jpeg" }), failure("input"))
  await assert.rejects(fb.publish(token, page, "text", { ...png, bytes: Buffer.alloc(4_000_001) }), failure("input"))
  await assert.rejects(fb.publish(token, page, "text", png), failure("mismatch"))
  assert.deepEqual(calls.map(path), ["me"])
})

test("no write retry even if receipts are missing or responses cannot be trusted", async () => {
  for (const reply of [new Error(token), new Response("bad"), new Response("x".repeat(262145)), rejected(2, 502),
    new Response("", { status: 403 }), { id: "456_789" }, { id: "456" }, { error: { code: 100 } },
    Response.json({ error: { code: 190, is_transient: true } }, { status: 400 })]) {
    const { fb, calls } = fixture(who, reply)
    await assert.rejects(fb.publish(token, page, "message"), failure("unknown"))
    assert.equal(calls.length, 2)
  }
  await assert.rejects(fixture(who, { id: "345" }).fb.publish(token, page, "message", png), failure("unknown"))
  await assert.rejects(fixture(who, rejected(200)).fb.publish(token, page, "message"), failure("denied"))
  await assert.rejects(fixture(rejected(190)).fb.publish(token, page, "message"), failure("expired"))
})

test("post-scoped aggregate counts, lifetime views and unique viewers retain true zeros", async () => {
  const metric = (name: string, value: number) => ({ data: [{ id: postId + "/insights/" + name + "/lifetime", name, period: "lifetime", values: [{ value }] }] })
  const { fb, calls } = fixture(who, post, { id: postId, reactions: { summary: { total_count: 0 } } },
    { id: postId, comments: { summary: { total_count: 9 } } }, { id: postId, shares: { count: 2 } },
    metric("post_media_view", 5), metric("post_total_media_view_unique", 4))
  assert.deepEqual(await fb.results(token, page, postId), {
    permalink: "https://www.facebook.com/123/posts/789", reactions: 0, comments: 9, shares: 2, views: 5, reach: 4,
  })
  assert.ok(calls.every(r => r.method === "GET"))
  assert.deepEqual(calls.slice(-2).map(r => new URL(r.url).searchParams.get("metric")), ["post_media_view", "post_total_media_view_unique"])
})

test("missing insights remain null, never show another Page's results, and skip ungranted metrics", async () => {
  const { fb, calls } = fixture(who, { ...post, permalink_url: "https://www.facebook.com.example.invalid/unsafe" },
    rejected(200), { id: postId, comments: { summary: { total_count: "0" } } }, { id: postId })
  const empty = { permalink: null, reactions: null, comments: null, shares: null, views: null, reach: null }
  assert.deepEqual(await fb.results(token, page, postId, false), empty)
  assert.ok(calls.every(r => !path(r).includes("insights")))
  await assert.rejects(fb.results(token, page, "321_123"), failure("input"))
  assert.equal(calls.length, 5)
  await assert.rejects(fixture(who, { ...post, id: "456_789" }).fb.results(token, page, postId), failure("mismatch"))
  await assert.rejects(fixture(who, { ...post, is_published: false }).fb.results(token, page, postId), failure("mismatch"))
  const late = fixture(who, post, { id: postId, reactions: { summary: { total_count: 3 } } }, rejected(10), rejected(10), rejected(200), { data: [] })
  assert.deepEqual(await late.fb.results(token, page, postId), { ...empty, permalink: "https://www.facebook.com/123/posts/789", reactions: 3 })
})
