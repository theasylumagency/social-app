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
const media = "https://app.unda.pro/api/meta/media/" + "A_-".repeat(14) + "B"
const first = { title: "დაგეგმე", link: "https://unda.pro/?source=fb#social", picture: media }
const second = { title: "🟢".repeat(70), link: first.link, picture: "https://unda.pro/images/card-2.jpg" }
const cards = [first, second]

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

test("photo Story uploads unpublished photo bytes, then creates only a Story on the verified Page", async () => {
  const { fb, calls } = fixture(who, { id: "300" }, { success: true, post_id: "789" })
  assert.equal(await fb.publish(token, page, "", png, { story: true }), postId)
  assert.deepEqual(calls.map(c => c.method + " " + path(c)), ["GET me", "POST 123/photos", "POST 123/photo_stories"])
  for (const request of calls) {
    assert.equal(request.headers.get("authorization"), "Bearer " + token)
    assert.ok(!request.url.includes(token))
    assert.equal(request.redirect, "error")
    assert.equal(new URL(request.url).searchParams.get("appsecret_proof"), createHmac("sha256", config.appSecret).update(token).digest("hex"))
  }
  const upload = await calls[1]!.formData()
  assert.deepEqual([...upload.keys()].sort(), ["published", "source"])
  assert.equal(upload.get("published"), "false")
  const file = upload.get("source")
  assert.ok(file instanceof Blob && file.type === png.mime)
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png.bytes)
  assert.deepEqual(Object.fromEntries(await calls[2]!.formData()), { photo_id: "300" })
  const full = fixture(who, { id: "301" }, { success: true, post_id: postId })
  assert.equal(await full.fb.publish(token, page, "", png, { story: true }), postId)
})

test("Story IDs keep exact digits even when Graph encodes large integers as JSON numbers", async () => {
  const { fb, calls } = fixture(who, new Response('{"id":122109226131579977}'),
    new Response('{"success":true,"post_id":122109226131579979}'))
  assert.equal(await fb.publish(token, page, "", png, { story: true }), "123_122109226131579979")
  assert.equal((await calls[2]!.formData()).get("photo_id"), "122109226131579977")
})

test("photo Stories reject mixed formats, invalid media and mismatched Page credentials before uploading", async () => {
  const { fb, calls } = fixture(owner)
  const options = { story: true }
  await assert.rejects(fb.publish(token, page, "text", png, options), failure("input"))
  await assert.rejects(fb.publish(token, page, "", undefined, options), failure("input"))
  await assert.rejects(fb.publish(token, page, "", { ...png, mime: "image/jpeg" }, options), failure("input"))
  await assert.rejects(fb.publish(token, page, "", png, { ...options, cards }), failure("input"))
  await assert.rejects(fb.publish(token, page, "", png, { ...options, scheduledAt: new Date(Date.now()+3600000).toISOString() }), failure("input"))
  await assert.rejects(fb.publish(token, page, "text", png, { story: "true" as unknown as boolean }), failure("input"))
  assert.equal(calls.length, 0)
  await assert.rejects(fb.publish(token, page, "", png, options), failure("mismatch"))
  assert.deepEqual(calls.map(path), ["me"])
})

test("ambiguous, invalid or rejected Story writes never trigger retries or a fallback post", async () => {
  for (const response of [new Error(token), { id: "." }, { id: "300", post_id: postId }, { id: "300", published: true },
    { id: "123_300" }, new Response('{"id":1.1}')]) {
    const { fb, calls } = fixture(who, response)
    await assert.rejects(fb.publish(token, page, "", png, { story: true }), failure("unknown"))
    assert.deepEqual(calls.map(path), ["me", "123/photos"])
  }
  const denied = fixture(who, rejected(200))
  await assert.rejects(denied.fb.publish(token, page, "", png, { story: true }), failure("denied"))
  assert.deepEqual(denied.calls.map(path), ["me", "123/photos"])
  for (const response of [new Error(token), new Response("partial"), { success: true }, { success: true, id: "300" },
    { post_id: postId }, { success: false, post_id: postId }, { success: true, post_id: "456_789" },
    { success: true, post_id: "789?secret" }, new Response('{"success":true,"post_id":1e9}'), rejected(100, 500)]) {
    const { fb, calls } = fixture(who, { id: "300" }, response)
    await assert.rejects(fb.publish(token, page, "", png, { story: true }), failure("unknown"))
    assert.deepEqual(calls.map(path), ["me", "123/photos", "123/photo_stories"])
  }
  const finalDenied = fixture(who, { id: "300" }, rejected(200))
  await assert.rejects(finalDenied.fb.publish(token, page, "", png, { story: true }), failure("denied"))
  assert.deepEqual(finalDenied.calls.map(path), ["me", "123/photos", "123/photo_stories"])
})

test("Story results match the receipt in Page stories, filter links and do not request feed interactions", async () => {
  const url = "https://www.facebook.com/stories/987/aBc-D9_Ef==/?view_single=1"
  const item = { post_id: "789", status: "published", url: url + "&fbclid=private#private" }
  const numericStory = fixture(who, { data: [item] })
  assert.deepEqual(await numericStory.fb.results(token, page, postId, true, true),
    { permalink: url, views: null, reach: null, reactions: null, comments: null, shares: null })
  assert.deepEqual(numericStory.calls.map(path), ["me","123/stories"])
  const metric = { data: [{ name: "post_media_view", period: "lifetime", values: [{ value: 0 }] }] }
  const { fb, calls } = fixture(who, { data: [{ ...item, post_id: "467", url: "https://wrong.test/" }, {...item,post_id:postId}] }, metric, rejected(100))
  assert.deepEqual(await fb.results(token, page, postId, true, true),
    { permalink: url, views: 0, reach: null, reactions: null, comments: null, shares: null })
  assert.deepEqual(calls.map(path), ["me", "123/stories", postId+"/insights", postId+"/insights"])
  assert.ok(calls.every(c => c.method === "GET"))
  assert.deepEqual(calls.slice(-2).map(r => new URL(r.url).searchParams.get("metric")), ["post_media_view", "post_total_media_view_unique"])
  for (const src of [undefined, "https://www.facebook.com/123/posts/789", "https://www.facebook.com/stories/789",
    "https://www.facebook.com.example.invalid/stories/123/abc", "https://u@facebook.com/stories/123/abc",
    "https://www.facebook.com/stories/123/../abc", "https://www.facebook.com/stories/123/abc\"onclick=yes"]) {
    const invalid = fixture(who, { data: [{ ...item, post_id: postId, url: src }] })
    assert.deepEqual(await invalid.fb.results(token, page, postId, false, true),
      { permalink: null, views: null, reach: null, reactions: null, comments: null, shares: null })
    assert.deepEqual(invalid.calls.map(path), ["me", "123/stories"])
  }
  const archived = fixture(who, { data: [{ ...item, status: "ARCHIVED" }] })
  assert.equal((await archived.fb.results(token, page, postId, false, true)).permalink, null)
  for (const data of [[], [{ ...item, post_id: "456_789" }], [item, item], [{ ...item, status: "processing" }]]) {
    const absent = fixture(who, { data })
    await assert.rejects(absent.fb.results(token, page, postId, true, true), failure("unavailable"))
    assert.deepEqual(absent.calls.map(path), ["me", "123/stories"])
  }
})

test("carousel is a single ordered link share with distinct images and no automatic end card", async () => {
  const { fb, calls } = fixture(who, { id: postId })
  assert.equal(await fb.publish(token, page, "cards", undefined, { cards }), postId)
  assert.deepEqual(calls.map(c => c.method + " " + path(c)), ["GET me", "POST 123/feed"])
  assert.deepEqual(Object.fromEntries(await calls[1]!.formData()), {
    message: "cards", published: "true", link: first.link,
    multi_share_end_card: "false", multi_share_optimized: "false",
    child_attachments: JSON.stringify(cards.map(({ title: name, link, picture }) => ({ link, name, picture }))),
  })
})

test("invalid cards, foreign URLs, credentials, explicit ports, duplicate pictures and mixed media make no requests", async () => {
  const { fb, calls } = fixture()
  const badLinks = ["http://unda.pro/", "https://unda.pro.evil.test/", "https://unda.pro@evil.test/",
    "https://user@unda.pro/", "https://@unda.pro/", "https://unda.pro:443/", "https://unda.pro:8443/",
    "https://app.unda.pro/", "https://unda.pro\\@evil.test/", "https://unda.pro/\nbad"]
  const badPictures = [media.slice(0, -1), media + "c", media + "?token=1", media + "/other", first.link,
    "https://external.test/card.png", "https://app.unda.pro/api/meta/review", "https://unda.pro/card.html"]
  const invalid = [...badLinks.map(link => ({ ...first, link })), ...badPictures.map(picture => ({ ...first, picture })),
    ...["", " ", "a\nb", "a\0b", "ს".repeat(71)].map(title => ({ ...first, title }))]
  for (const row of [[], [first], [first, first], [first, { ...second, picture: media }], [...cards, ...cards, ...cards],
    ...invalid.map(card => [card, second])]) {
    await assert.rejects(fb.publish(token, page, "test", undefined, { cards: row }), failure("input"))
  }
  await assert.rejects(fb.publish(token, page, "test", png, { cards }), failure("input"))
  assert.equal(calls.length, 0)
})

const ownership = (id: string) => ({ id, ownership_permissions: { can_customize_link_posts: true } })

test("carousel preview uses the Page token and checks each exact destination once via Graph URL node reads", async () => {
  const other = "https://www.unda.pro/a,b?x=ზ&fields=invalid#section"
  const { fb, calls } = fixture(who, ownership(first.link), ownership(other))
  assert.equal(await fb.verifyLinks(token, page, [first.link, first.link, other, first.link, other]), true)
  assert.deepEqual(calls.map(path), ["me", "", ""])
  for (const [index, request] of calls.slice(1).entries()) {
    const url = new URL(request.url)
    assert.equal(url.origin + url.pathname, "https://graph.facebook.com/v27.0/")
    assert.equal(url.hash, "")
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      id: [first.link, other][index],
      fields: "ownership_permissions{can_customize_link_posts}",
      appsecret_proof: createHmac("sha256", config.appSecret).update(token).digest("hex"),
    })
    assert.equal(request.headers.get("authorization"), "Bearer " + token)
    assert.equal(request.method, "GET")
    assert.equal(request.cache, "no-store")
    assert.equal(request.redirect, "error")
    assert.equal(request.credentials, "omit")
  }
  const same = fixture(who, ownership(first.link))
  assert.equal(await same.fb.verifyLinks(token, page, [first.link, first.link]), true)
  assert.deepEqual(same.calls.map(path), ["me", ""])
})

test("carousel preview requires an exact id and explicit true for every link and never retries or writes", async () => {
  const id = "https://unda.pro/second", links = [first.link, id]
  for (const node of [{}, { id }, ownership(first.link), { ownership_permissions: ownership(id).ownership_permissions },
    { id, ownership_permissions: null }, { id, ownership_permissions: [] }, { id, can_customize_link_posts: true },
    ...[false, "true", 1, null].map(value => ({ id, ownership_permissions: { can_customize_link_posts: value } }))]) {
    const { fb, calls } = fixture(who, ownership(first.link), node)
    assert.equal(await fb.verifyLinks(token, page, links), false)
    assert.deepEqual(calls.map(c => c.method), ["GET", "GET", "GET"])
  }
  for (const [error, kind] of [[rejected(190), "expired"], [rejected(10), "permissions"],
    [new Error(token), "unavailable"], [new Response("invalid"), "unavailable"]] as const) {
    const { fb, calls } = fixture(who, error)
    await assert.rejects(fb.verifyLinks(token, page, links), failure(kind))
    assert.deepEqual(calls.map(c => c.method), ["GET", "GET"])
  }
  const wrong = fixture(owner)
  await assert.rejects(wrong.fb.verifyLinks(token, page, links), failure("mismatch"))
  assert.deepEqual(wrong.calls.map(path), ["me"])
})

test("carousel ownership checks validate every card before contacting Meta", async () => {
  const { fb, calls } = fixture()
  for (const bad of [[], [first.link], Array(6).fill(first.link), new Array<string>(2),
    ...["http://unda.pro/", "https://unda.pro.invalid/", "https://unda.pro:443/", "https://@unda.pro/",
      "https://unda.pro/\ud800", media].map(link => [first.link, link])]) {
    await assert.rejects(fb.verifyLinks(token, page, bad), failure("input"))
  }
  await assert.rejects(fb.verifyLinks("", page, [first.link, first.link]), failure("input"))
  await assert.rejects(fb.verifyLinks(token, { ...page, id: "" }, [first.link, first.link]), failure("input"))
  assert.equal(calls.length, 0)
})

test("native scheduling never sends published=true for text, photo or carousel", async () => {
  const seconds = Math.floor(Date.now() / 1000) + 1800
  const scheduledAt = new Date(seconds * 1000).toISOString()
  const { fb, calls } = fixture(who, { id: postId }, who, { id: "300", post_id: postId }, who, { id: postId })
  assert.equal(await fb.publish(token, page, "later", undefined, { scheduledAt }), postId)
  assert.equal(await fb.publish(token, page, "later", png, { scheduledAt }), postId)
  const five = Array.from({ length: 5 }, (_, i) => ({ ...first, link: "https://www.unda.pro/", picture: "https://unda.pro/card-" + i + ".png" }))
  assert.equal(await fb.publish(token, page, "later", undefined, { scheduledAt, cards: five }), postId)
  assert.deepEqual(calls.map(path), ["me", "123/feed", "me", "123/photos", "me", "123/feed"])
  for (const index of [1, 3, 5]) {
    const body = await calls[index]!.formData()
    assert.equal(body.get("published"), "false")
    assert.equal(body.get("scheduled_publish_time"), String(seconds))
    assert.equal(body.get("unpublished_content_type"), index === 3 ? "SCHEDULED" : null)
    assert.equal(body.has("source"), index === 3)
    assert.equal(body.has("child_attachments"), index === 5)
  }
})

test("reject invalid times before any request and recheck the minimum delay after Page verification", async t => {
  const now = Date.parse("2028-02-11T00:00:00Z")
  const time = (seconds: number) => new Date(now + seconds * 1000).toISOString()
  const clock = t.mock.method(Date, "now", () => now)
  const { fb, calls } = fixture(who, { id: postId }, who, { id: postId })
  for (const scheduledAt of ["", "now", "2028-02-30T10:00:00Z", time(900).slice(0, -1), time(-1), time(599), time(30 * 86400 + 1)]) {
    await assert.rejects(fb.publish(token, page, "test", undefined, { scheduledAt }), failure("input"))
  }
  assert.equal(calls.length, 0)
  for (const seconds of [600, 30 * 86400]) {
    assert.equal(await fb.publish(token, page, "test", undefined, { scheduledAt: time(seconds) }), postId)
  }
  const stale = fixture(who)
  clock.mock.mockImplementation(() => now + 2000)
  clock.mock.mockImplementationOnce(() => now)
  await assert.rejects(stale.fb.publish(token, page, "test", undefined, { scheduledAt: time(601) }), failure("input"))
  assert.deepEqual(stale.calls.map(path), ["me"])
})

test("short photo post_id requires a Page-bound read, never a new write or the photo node ID", async () => {
  const receipt = { id: "300", post_id: "789" }
  const { fb, calls } = fixture(who, receipt, { id: postId })
  assert.equal(await fb.publish(token, page, "test", png), postId)
  assert.deepEqual(calls.map(c => c.method + " " + path(c)), ["GET me", "POST 123/photos", "GET " + postId])
  for (const reply of [{ id: "456_789" }, { id: "789" }, rejected(190), new Error(token)]) {
    const lost = fixture(who, receipt, reply)
    await assert.rejects(lost.fb.publish(token, page, "test", png), failure("unknown"))
    assert.equal(lost.calls.filter(c => c.method === "POST").length, 1)
  }
})

test("ambiguous scheduled deliveries and rejected link shares never trigger a fallback or retry", async () => {
  const scheduledAt = new Date(Date.now() + 3600000).toISOString()
  for (const [reply, expected] of [[new Error(token), "unknown"], [{ id: "wrong" }, "unknown"], [rejected(100), "denied"]] as const) {
    const { fb, calls } = fixture(who, reply)
    await assert.rejects(fb.publish(token, page, "test", undefined, { cards, scheduledAt }), failure(expected))
    assert.deepEqual(calls.map(path), ["me", "123/feed"])
  }
  const photo = fixture(who, { id: "789" })
  await assert.rejects(photo.fb.publish(token, page, "test", png, { scheduledAt }), failure("unknown"))
  assert.deepEqual(photo.calls.map(path), ["me", "123/photos"])
})

test("publication needs a verified Page, matching post and explicit boolean, never just elapsed time", async () => {
  const seconds = Math.floor(Date.now() / 1000) - 60
  const pending = { id: postId, is_published: false, scheduled_publish_time: seconds }
  const { fb, calls } = fixture(who, pending, who, post)
  assert.deepEqual(await fb.scheduledStatus(token, page, postId), { published: false, scheduledAt: new Date(seconds * 1000).toISOString() })
  assert.deepEqual(await fb.scheduledStatus(token, page, postId), { published: true, scheduledAt: null })
  assert.deepEqual(calls.map(path), ["me", postId, "me", postId])
  assert.ok(calls.every(c => c.method === "GET"))
  assert.equal(new URL(calls[1]!.url).searchParams.get("fields"), "id,is_published,scheduled_publish_time")
  await assert.rejects(fb.scheduledStatus(token, page, "456_789"), failure("input"))
  await assert.rejects(fixture(owner).fb.scheduledStatus(token, page, postId), failure("mismatch"))
  await assert.rejects(fixture(who, { ...post, id: "456_789" }).fb.scheduledStatus(token, page, postId), failure("mismatch"))
  for (const reply of [{ id: postId }, { ...post, is_published: "false" }, { ...pending, scheduled_publish_time: "soon" }]) {
    await assert.rejects(fixture(who, reply).fb.scheduledStatus(token, page, postId), failure("unavailable"))
  }
  for (const reply of [{ id: postId }, pending, { ...post, is_published: "true" }]) {
    const future = fixture(who, reply)
    await assert.rejects(future.fb.results(token, page, postId), failure("mismatch"))
    assert.deepEqual(future.calls.map(path), ["me", postId])
  }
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
