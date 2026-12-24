import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { readZernioAccountHealth, verifyLinkedInMember } from "../src/infrastructure/zernio/accounts"
import { createConnectionContextCipher } from "../src/infrastructure/zernio/connection-context"
import { fakeZernio, origin, secrets } from "./social-connections-fixture"

const callback = `${origin}/api/social/connections/callback?flow=opaque`

async function start(f: ReturnType<typeof fakeZernio>, channel: "facebook" | "instagram" | "linkedin") {
  const result = await f.provider.connectUrl(channel, "profile-1", callback)
  assert.equal(result.type, "redirect")
  return result.context
}

test("profile creation uses a deterministic name and idempotency key, and recovers a v1 profile by exact name", async () => {
  const f = fakeZernio()
  assert.equal(await f.provider.ensureProfile("brand-owner"), "profile-1")
  assert.equal(await f.provider.ensureProfile("brand-owner"), "profile-1")
  const writes = f.calls.filter((c) => c.method === "POST")
  assert.equal(writes.length, 1)
  assert.match(writes[0]!.headers.get("idempotency-key")!, /^unda-profile-[a-f0-9]{64}$/u)
  assert.equal(writes[0]!.body!.name, `UNDA ${writes[0]!.headers.get("idempotency-key")!.slice(13)}`)
  assert.equal(writes[0]!.body!.externalId, `unda-${writes[0]!.headers.get("idempotency-key")!.slice(13)}`)
  assert.equal(f.calls[0]!.url.searchParams.get("includeOverLimit"), "true")
  f.state.transform = (_url, data) => ({ ...data, data: [{ ...(data.data as object[])[0], externalId: "other-brand" }] })
  await assert.rejects(f.provider.ensureProfile("brand-owner"), { code: "accountMismatch" })
})

test("v2 requests portfolio only for Facebook, headless selection, direct Instagram login and no ads", async () => {
  const f = fakeZernio()
  for (const channel of ["facebook", "instagram", "linkedin"] as const) {
    await start(f, channel)
    const call = f.calls.at(-1)!
    assert.equal(call.method, "POST")
    assert.equal(call.url.href, "https://api.zernio.com/v2/connections")
    assert.deepEqual(call.body, { platform: channel, profileId: "profile-1", redirectUrl: callback, hostedSelection: false,
      welcome: false, scopes: channel === "facebook" ? ["posting", "analytics", "portfolio"] : ["posting", "analytics"],
      ...(channel === "instagram" ? { loginMethod: "instagram_login" } : {}) })
  }
  f.state.transform = (_url, data) => ({ ...data, authUrl: "https://attacker.example/oauth" })
  await assert.rejects(start(f, "facebook"))
  await assert.rejects(f.provider.connectUrl("facebook", "profile-1", "https://other.example/callback"))
})

test("headless options are display-only. The choice sends its id and proof and verifies the default destination", async () => {
  const f = fakeZernio()
  const context = await start(f, "facebook")
  const result = await f.provider.callback("facebook", "profile-1", context, f.query())
  assert.equal(result.type, "selection")
  assert.deepEqual(result.pages, [{ id: "page-1", name: "First Page" }, { id: "page-2", name: "Chosen Page" }])
  for (const secret of secrets) assert.ok(!JSON.stringify(result.pages).includes(secret))
  assert.equal(f.calls.filter((c) => c.method === "POST").length, 1, "listing must never select the first Page")
  const account = await f.provider.selectPage("facebook", "profile-1", context, result.pages[1]!, null, result.completionToken)
  const selected = f.calls.find((c) => c.method === "POST" && c.url.pathname.endsWith("/complete"))!
  assert.deepEqual(selected.body, { optionIds: ["page-2"], completionToken: f.query().get("completionToken") })
  assert.equal(account.nativeAccountRef, "page-2")
  assert.equal(account.providerAccountRef, "account-facebook")
  assert.ok(f.calls.some((c) => c.url.pathname.endsWith("/destinations")))
  assert.ok(f.calls.every((c) => !c.headers.has("x-connect-token")))
  for (const secret of secrets) assert.ok(!JSON.stringify(account).includes(secret))
})

test("a stale selection redirect cannot be promoted to an immediate connection", async () => {
  const f = fakeZernio()
  const context = await start(f, "facebook")
  f.state.transform = (url, data) => url.pathname.endsWith(context) ?
    { ...data, status: "connected", accountIds: ["account-facebook"] } : data
  await assert.rejects(f.provider.callback("facebook", "profile-1", context, f.query()), { code: "invalidFlow" })
  assert.equal(f.calls.length, 2)
})

test("empty and single-Page lists still require a separate explicit selection", async () => {
  for (const count of [0, 1]) {
    const f = fakeZernio()
    f.state.pages = f.state.pages.slice(0, count)
    const context = await start(f, "facebook")
    const result = await f.provider.callback("facebook", "profile-1", context, f.query())
    assert.equal(result.type, "selection")
    assert.equal(f.calls.filter((c) => c.url.pathname.endsWith("/complete")).length, 0)
  }
})

test("Instagram refetch rejects wrong connection, profile, account, channel, inactive account, invalid token and health", async (t) => {
  for (const fault of ["connection", "connection-platform", "connection-profile", "account", "profile", "channel", "inactive", "disabled",
    "parked", "reconnect", "restricted", "token", "health-account", "health-channel", "health-profile", "health-error", "health-unknown", "health-reconnect"]) {
    await t.test(fault, async () => {
      const f = fakeZernio()
      const context = await start(f, "instagram")
      f.state.transform = (url, data) => {
        if (url.pathname.endsWith(context)) {
          if (fault === "connection") data.id = "unrelated-id"
          if (fault === "connection-platform") data.platform = "facebook"
          if (fault === "connection-profile") data.profileId = "another-profile"
        } else if (url.pathname.endsWith("/account-instagram")) {
          if (fault === "account") data.id = "other-account"
          if (fault === "profile") data.profileId = "other-profile"
          if (fault === "channel") data.platform = "facebook"
          if (fault === "inactive") data.isActive = false
          if (fault === "disabled") data.isEnabled = false
          if (fault === "parked") data.status = "parked"
          if (fault === "reconnect") data.needsReconnection = true
          if (fault === "restricted") data.platformStatus = "restricted"
        } else if (url.pathname.endsWith("/health")) {
          if (fault === "token") data.tokenValid = false
          if (fault === "health-account") data.id = "other-account"
          if (fault === "health-channel") data.platform = "facebook"
          if (fault === "health-profile") data.profileId = "other-profile"
          if (fault === "health-error") data.status = "error"
          if (fault === "health-unknown") data.status = "future-status"
          if (fault === "health-reconnect") data.needsReconnect = true
        }
        return data
      }
      await assert.rejects(f.provider.callback("instagram", "profile-1", context, f.query()))
    })
  }
  const f = fakeZernio()
  const context = await start(f, "instagram")
  const query = f.query()
  query.set("platform", "facebook")
  await assert.rejects(f.provider.callback("instagram", "profile-1", context, query))
  assert.equal(f.calls.length, 1)
  const verified = await f.provider.callback("instagram", "profile-1", context, f.query())
  assert.equal(verified.type, "connected")
  assert.equal(verified.account.nativeAccountRef, "ig-123", "use platformUserId, never a provider id")
})

test("health respects platform publishing restrictions and analytics support independently of token validity", async () => {
  const f = fakeZernio()
  f.state.transform = (_url, data) => ({ ...data, publishingRestriction: { blocksPublishNow: true }, analyticsSupported: false })
  assert.deepEqual(await readZernioAccountHealth(f.client, "account-linkedin", { profileRef: "profile-1", channel: "linkedin" }), {
    connectionStatus: "connected", canPublish: false, canFetchAnalytics: false, capabilities: { publish: false, analytics: false },
  })
})

test("Facebook verification refuses a different native Page and follows cursors when the default is on page two", async () => {
  for (const wrongPage of [true, false]) {
    const f = fakeZernio()
    const context = await start(f, "facebook")
    const result = await f.provider.callback("facebook", "profile-1", context, f.query())
    assert.equal(result.type, "selection")
    f.state.transform = (url, data) => {
      if (!url.pathname.endsWith("/destinations")) return data
      if (!url.searchParams.get("cursor")) return { data: [], pagination: { hasMore: true, nextCursor: "opaque + /" } }
      return { data: [{ kind: "page", id: wrongPage ? "wrong-page" : "page-2", isDefault: true }], pagination: { hasMore: false, nextCursor: null } }
    }
    const choice = f.provider.selectPage("facebook", "profile-1", context, result.pages[1]!, null, result.completionToken)
    if (wrongPage) await assert.rejects(choice, { code: "accountMismatch" })
    else assert.equal((await choice).nativeAccountRef, "page-2")
    assert.equal(f.calls.at(-1)!.url.searchParams.get("cursor"), "opaque + /")
  }
})

test("LinkedIn personal publication guard refuses a changed member, profile, or organization destination", async () => {
  const f = fakeZernio()
  const args = ["profile-1", "account-linkedin", "urn:li:person:user-123"] as const
  f.state.linkedInId = "personal"
  await verifyLinkedInMember(f.client, ...args)
  await assert.rejects(verifyLinkedInMember(f.client, "another-profile", args[1], args[2]))
  await assert.rejects(verifyLinkedInMember(f.client, args[0], args[1], "urn:li:person:someone-else"))
  f.state.linkedInId = "123"
  await assert.rejects(verifyLinkedInMember(f.client, ...args))
})

test("disconnect refuses foreign profiles, unknown jobs, incomplete results and failed jobs", async () => {
  const f = fakeZernio()
  await assert.rejects(f.provider.disconnect("other-profile", "account-facebook"))
  assert.equal(f.calls.filter((call) => call.method === "DELETE").length, 0)
  for (const fault of [{ type: "profile_delete" }, { id: "unrelated" }, { status: "failed" }, { result: { disconnected: false } },
    { result: { disconnected: true, accountId: "other" } }]) {
    f.state.transform = (url, data) => url.pathname.includes("/jobs/") ? { ...data, ...fault } : data
    await assert.rejects(f.provider.disconnect("profile-1", "account-facebook"))
  }
  const writes = f.calls.filter((call) => call.method === "DELETE")
  assert.equal(writes.length, 5)
  assert.ok(writes.every((call) => !call.url.search && call.headers.has("idempotency-key")))
  assert.equal(new Set(writes.map((call) => call.headers.get("idempotency-key"))).size, 1)
})

test("AES-GCM context is randomized and bound to its intent; tampering and wrong keys fail closed", () => {
  const cipher = createConnectionContextCipher(Buffer.alloc(32, 7).toString("base64"))
  const id = randomUUID()
  const sealed = cipher.seal(secrets[0]!, id)
  assert.equal(cipher.open(sealed, id), secrets[0])
  assert.notDeepEqual(sealed.ciphertext, cipher.seal(secrets[0]!, id).ciphertext)
  assert.throws(() => cipher.open(sealed, randomUUID()))
  const tampered = Buffer.from(sealed.ciphertext); tampered[0] = tampered[0]! ^ 1
  assert.throws(() => cipher.open({ ...sealed, ciphertext: tampered }, id))
  assert.throws(() => createConnectionContextCipher(Buffer.alloc(32, 8).toString("base64")).open(sealed, id))
  assert.throws(() => createConnectionContextCipher("invalid"))
})
