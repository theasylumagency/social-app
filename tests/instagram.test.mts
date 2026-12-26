import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { InstagramError, instagramProvider, type InstagramAccount, type InstagramInput } from "../src/infrastructure/meta/instagram"

const secret = "private-secret", token = "private-page-token", user = "private-user-token"
const pageId = "123", id = "17841400112233445", username = "test_unda"
const account: InstagramAccount = { pageId, id, username, accountType: "UNKNOWN" }
const me = { id: pageId, instagram_business_account: { id, username } }
const page = { id: pageId, access_token: token, instagram_business_account: { id } }
const permissions = ["pages_show_list", "business_management", "instagram_basic", "pages_read_engagement",
  "instagram_content_publish", "instagram_manage_insights"].map(permission => ({ permission, status: "granted" }))
const asset = "https://app.unda.pro/api/meta/media/" + "A".repeat(43)
const caption = "ქართული & #კერამიკა\n☕️"
const photo = { kind: "image", url: asset, caption, aiGenerated: true } as const
const container = "17842012345678901", finished = { id: container, status_code: "FINISHED" }
const media = { id: "12345678901", owner: { id }, username, media_product_type: "REELS", permalink: "https://www.instagram.com/reel/aa_bC-D/" }

function fixture(...responses: unknown[]) {
  const calls: Request[] = []
  const provider = instagramProvider("v27.0", async (url, init) => {
    calls.push(new Request(url, init))
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next ?? {})
  }, secret)
  return { calls, provider }
}
const failure = (kind: InstagramError["kind"]) => (e: unknown) => e instanceof InstagramError && e.kind === kind &&
  !e.cause && ![secret, token, user, asset, "sensitive"].some(x => (String(e) + JSON.stringify(e) + e.stack).includes(x))
const params = (r: Request) => new URL(r.url).searchParams
const form = async (r: Request) => Object.fromEntries(new URLSearchParams(await r.text()))
function request(r: Request, method: string, path: string, bearer = token) {
  assert.equal(r.method, method)
  const url = new URL(r.url)
  assert.equal(url.origin + url.pathname, "https://graph.facebook.com/v27.0/" + path)
  assert.equal(r.headers.get("authorization"), "Bearer " + bearer)
  assert.equal(url.searchParams.get("appsecret_proof"), createHmac("sha256", secret).update(bearer).digest("hex"))
  for (const key of [secret, token, user, asset, "access_token"]) assert.ok(!url.searchParams.has(key) && !url.href.includes(key === "access_token" ? key + "=" : key))
  assert.equal(r.cache, "no-store")
  assert.equal(r.credentials, "omit")
  assert.equal(r.redirect, "error")
}

test("grant scopes a User token to one Page then verifies the Page token's own linked professional account", async () => {
  const { provider, calls } = fixture({ data: permissions, paging: { next: "https://invalid.test/" } }, page, me)
  assert.deepEqual(await provider.grant(user, pageId, "@TEST_unda"), { token, account })
  assert.equal(calls.length, 3)
  request(calls[0]!, "GET", "me/permissions", user)
  request(calls[1]!, "GET", pageId, user)
  request(calls[2]!, "GET", "me")
  assert.equal(params(calls[1]!).get("fields"), "id,access_token,instagram_business_account")
  assert.equal(params(calls[2]!).get("fields"), "id,instagram_business_account{id,username}")
})

test("missing, denied and conflicting grants stop before requesting a Page token", async () => {
  for (const item of permissions) {
    const denied = { ...item, status: "declined" }
    const rest = permissions.filter(p => p !== item)
    for (const data of [rest, [...rest, denied], [...permissions, denied]]) {
      const { provider, calls } = fixture({ data })
      await assert.rejects(provider.grant(user, pageId, username), failure("permissions"))
      assert.equal(calls.length, 1)
    }
  }
})

test("rejects unrelated pages, disconnected IG, token substitution, account changes and username drift", async () => {
  for (const [grant, current, kind] of [
    [{ ...page, id: "2" }, me, "mismatch"],
    [{ ...page, instagram_business_account: null }, me, "empty"],
    [{ ...page, access_token: user }, me, "permissions"],
    [{ ...page, access_token: undefined }, me, "permissions"],
    [page, { ...me, id: "2" }, "mismatch"],
    [page, { ...me, instagram_business_account: { id: "2", username } }, "mismatch"],
    [page, { ...me, instagram_business_account: { id, username: "other" } }, "mismatch"],
  ] as const) {
    const { provider, calls } = fixture({ data: permissions }, grant, current)
    await assert.rejects(provider.grant(user, pageId, username), failure(kind))
    assert.equal(calls.filter(x => x.method !== "GET").length, 0)
  }
})

test("only a separately pinned Business ID can enable Stories", async () => {
  const { provider, calls } = fixture(me, me, me, { id: container }, me, { id: "19" })
  await assert.rejects(provider.identity(token, pageId, username, undefined, "BUSINESS"), failure("input"))
  await assert.rejects(provider.identity(token, pageId, username, "88", "BUSINESS"), failure("mismatch"))
  const business = await provider.identity(token, pageId, username, id, "BUSINESS")
  const story = { kind: "story", url: asset, aiGenerated: true } as const
  await assert.rejects(provider.create(token, account, story), failure("permissions"))
  await assert.rejects(provider.create(token, { ...account, accountType: "MEDIA_CREATOR" }, story), failure("permissions"))
  assert.equal(calls.length, 2)
  assert.equal(await provider.create(token, business, story), container)
  assert.equal(await provider.create(token, business, { ...story, video: true }), "19")
  assert.deepEqual(await form(calls[3]!), { image_url: asset, media_type: "STORIES", is_ai_generated: "true" })
  assert.deepEqual(await form(calls[5]!), { video_url: asset, media_type: "STORIES", is_ai_generated: "true" })
})

test("exact media forms, opt-in sharing to feed and AI self-disclosure only on parent containers", async () => {
  for (const [input, expected] of [
    [photo, { image_url: asset, caption, is_ai_generated: "true" }],
    [{ kind: "reel", url: asset, caption, aiGenerated: true }, { video_url: asset, caption, media_type: "REELS", share_to_feed: "false", is_ai_generated: "true" }],
    [{ kind: "reel", url: asset, caption: "", shareToFeed: true }, { video_url: asset, media_type: "REELS", share_to_feed: "true" }],
    [{ kind: "child", url: asset }, { image_url: asset, is_carousel_item: "true" }],
    [{ kind: "child", url: asset, video: true }, { video_url: asset, media_type: "VIDEO", is_carousel_item: "true" }],
    [{ kind: "carousel", children: ["4", "2", "3"], caption, aiGenerated: true }, { media_type: "CAROUSEL", children: "4,2,3", caption, is_ai_generated: "true" }],
  ] satisfies [InstagramInput, Record<string, string>][]) {
    const { provider, calls } = fixture(me, { id: container })
    assert.equal(await provider.create(token, account, input), container)
    assert.equal(calls.length, 2)
    request(calls[0]!, "GET", "me")
    request(calls[1]!, "POST", id + "/media")
    assert.deepEqual(await form(calls[1]!), expected)
  }
})

test("validates exact private asset authority, container IDs, captions and intent before any request", async () => {
  const { provider, calls } = fixture()
  assert.throws(() => instagramProvider("v27.0/../v26.0"), failure("configuration"))
  await assert.rejects(provider.grant(user, "123/profile", username), failure("input"))
  await assert.rejects(provider.identity(token + "\n", pageId, username), failure("input"))
  await assert.rejects(provider.status(token, "123?fields=access_token"), failure("input"))
  await assert.rejects(provider.publish(token, account, "../me"), failure("input"))
  await assert.rejects(provider.results(token, account, "00"), failure("input"))
  for (const url of [asset.slice(0, -1), asset + "A", asset + "?a", asset + "#b", asset + "\n", asset.replace("https", "http"),
    asset.replace(".pro", ".pro:443"), asset.replace(".pro", ".pro@other.site"), asset.replace(".pro", ".pro.other.site"), asset.replace("/api", "/../api")]) {
    await assert.rejects(provider.create(token, account, { ...photo, url }), failure("input"))
  }
  for (const input of [
    ...["☕".repeat(2201), "\u0000", "\ud800", "@t ".repeat(21), "#ტ ".repeat(31)].map(caption => ({ ...photo, caption })),
    { ...photo, aiGenerated: "false" }, { ...photo, media_type: "REELS" }, { ...photo, kind: "child" },
    { ...photo, kind: "story" }, { kind: "child", url: asset, aiGenerated: true }, { ...photo, kind: "reel", shareToFeed: "false" },
    ...[[], ["1"], ["2", "2"], ["3", ".."], ["1", 2], ["1", , "2"], Array.from({ length: 21 }, (_, i) => String(i + 1))]
      .map(children => ({ kind: "carousel", children, caption })),
  ]) await assert.rejects(provider.create(token, account, input as InstagramInput), failure("input"))
  assert.equal(calls.length, 0)
})

test("a changed association prevents all downstream writes and reads", async () => {
  const drift = { ...me, instagram_business_account: { id: "456", username } }
  const { provider, calls } = fixture(drift, drift, drift)
  await assert.rejects(provider.create(token, account, photo), failure("mismatch"))
  await assert.rejects(provider.publish(token, account, container), failure("mismatch"))
  await assert.rejects(provider.results(token, account, media.id), failure("mismatch"))
  assert.deepEqual(calls.map(r => r.method), ["GET", "GET", "GET"])
})

test("publish checks FINISHED and sends one form; no automatic polling or re-publishing", async () => {
  const { provider, calls } = fixture(me, finished, { id: media.id })
  assert.equal(await provider.publish(token, account, container), media.id)
  assert.equal(calls.length, 3)
  request(calls[0]!, "GET", "me")
  request(calls[1]!, "GET", container)
  assert.equal(params(calls[1]!).get("fields"), "id,status_code")
  request(calls[2]!, "POST", id + "/media_publish")
  assert.deepEqual(await form(calls[2]!), { creation_id: container })
  for (const [state, kind] of [["PUBLISHED", "unknown"], ["IN_PROGRESS", "unavailable"], ["EXPIRED", "denied"],
    ["ERROR", "denied"], ["unexpected", "unavailable"]] as const) {
    const f = fixture(me, { id: container, status_code: state })
    await assert.rejects(f.provider.publish(token, account, container), failure(kind))
    assert.deepEqual(f.calls.map(r => r.method), ["GET", "GET"])
  }
  await assert.rejects(fixture({ ...finished, id: "77" }).provider.status(token, container), failure("mismatch"))
})

test("uncertain receipts, network errors and transient Graph errors never cause retries or disclose payloads", async () => {
  const sensitive = [token, user, secret, asset].join(" ")
  const graphError = (code: number, status = 400, transient = false) =>
    Response.json({ error: { code, is_transient: transient, message: sensitive } }, { status })
  for (const result of [new Error(sensitive), new Response(sensitive), new Response("x".repeat(262145)), graphError(1, 503),
    graphError(1, 400, true), { id: 1234 }, { id: sensitive }, { error: { code: 1234 }, id: media.id },
    { success: false, id: media.id }, Response.json({ success: true, error: { code: 1234 } }, { status: 400 })]) {
    const { provider, calls } = fixture(me, finished, result)
    await assert.rejects(provider.publish(token, account, container), failure("unknown"))
    assert.equal(calls.length, 3)
  }
  await assert.rejects(fixture(me, graphError(10)).provider.create(token, account, photo), failure("denied"))
  await assert.rejects(fixture(me, {}).provider.create(token, account, photo), failure("unknown"))
  await assert.rejects(fixture(graphError(190)).provider.status(token, container), failure("expired"))
  await assert.rejects(fixture(graphError(10)).provider.status(token, container), failure("permissions"))
  await assert.rejects(fixture(new Error(sensitive)).provider.status(token, container), failure("unavailable"))
})

test("reads owned media aggregate metrics only and preserves measured zero versus missing data", async () => {
  const entry = (name: string, value: unknown) => ({ name, period: "lifetime", values: [{ value }] })
  const data = [entry("views", 7), entry("reach", 4), entry("likes", 0), entry("comments", -1), entry("shares", "3"), entry("saved", 1)]
  const { provider, calls } = fixture(me, media, { data })
  assert.deepEqual(await provider.results(token, account, media.id),
    { permalink: media.permalink, views: 7, reach: 4, likes: 0, shares: null, comments: null, saved: 1 })
  request(calls[1]!, "GET", media.id)
  request(calls[2]!, "GET", media.id + "/insights")
  assert.equal(params(calls[2]!).get("metric"), "views,reach,shares,likes,comments,saved")
  assert.equal(calls.length, 3)
  const story = { ...media, media_product_type: "STORY", permalink: "https://www.instagram.com/stories/" + username + "/123/" }
  const f = fixture(me, story, { data })
  assert.deepEqual(await f.provider.results(token, account, media.id),
    { permalink: story.permalink, views: 7, reach: 4, likes: null, shares: null, comments: null, saved: null })
  assert.equal(params(f.calls[2]!).get("metric"), "views,reach,shares")
})

test("rejects mismatched media and never returns untrusted or query-bearing links", async () => {
  for (const fields of [{ id: "44" }, { owner: null }, { owner: { id: "456" } }, { username: "other" }, { media_product_type: "AD" }]) {
    const { provider, calls } = fixture(me, { ...media, ...fields })
    await assert.rejects(provider.results(token, account, media.id), failure("mismatch"))
    assert.equal(calls.length, 2)
  }
  for (const permalink of ["https://www.instagram.com@invalid.test/p/x/", media.permalink + "?access_token=" + token,
    "https://www.instagram.com/stories/other/123/"]) {
    const { provider } = fixture(me, { ...media, permalink, media_product_type: "FEED" }, { data: [] })
    assert.equal((await provider.results(token, account, media.id)).permalink, null)
  }
})
