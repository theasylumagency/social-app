import test from "node:test"
import assert from "node:assert/strict"
import { checkWebhook } from "../scripts/zernio-webhook.mjs"
import { readZernioEnvironment } from "../src/infrastructure/zernio/environment"

test("webhook setup checks by default, preserves v1 and only creates one verified v2 subscription", async () => {
  const env = readZernioEnvironment({ NODE_ENV: "test", ZERNIO_API_KEY: "fake",
    BETTER_AUTH_URL: "https://example.test", SOCIAL_ANALYTICS_ENABLED: "true", ZERNIO_WEBHOOK_SECRET: "local-only-secret-for-testing" })
  const hooks: Record<string, unknown>[] = [{url: "https://example.test/api/webhooks/zernio", isActive: true, payloadVersion: 1}]
  let writes = 0
  const mock: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin,"https://api.zernio.com")
    if (init?.method === "GET" && url.pathname === "/v2/webhooks/current/credentials") {
      return Response.json({ secret: env.webhookSecret })
    }
    assert.equal(url.pathname, "/v2/webhooks")
    if (init?.method === "GET") return Response.json({ data: hooks, pagination: { hasMore: false, nextCursor: null } })
    assert.equal(init?.method, "POST")
    writes++
    assert.ok(new Headers(init.headers).get("Idempotency-Key"))
    const {secret, ...fields} = JSON.parse(String(init.body))
    assert.equal(secret, env.webhookSecret)
    assert.ok(fields.events.includes("analytics.synced"))
    assert.equal(fields.url, hooks[0]!.url)
    const hook = { ...fields, id: "current", payloadVersion: 2, hasSecret: true, isActive: true,
      disabledResourceGroups: [], profileIds: [], accountIds: [] }
    hooks.push(hook)
    return Response.json({ ...hook, secret }, { status: 201 })
  }
  assert.deepEqual(await checkWebhook(env, false, mock), { state: "missing", legacy: 1 })
  assert.equal(writes, 0)
  assert.deepEqual(await checkWebhook(env, true, mock), { state: "created", legacy: 1 })
  assert.deepEqual(await checkWebhook(env, true, mock), { state: "verified", legacy: 1 })
  await assert.rejects(() => checkWebhook({ ...env, webhookSecret: "different-local-only-test-key" }, true, mock), /mismatch/)
  hooks[1]!.disabledResourceGroups = ["messages", "billing", "ads"]
  assert.deepEqual(await checkWebhook(env, false, mock), { state: "verified", legacy: 1 })
  for (const blocked of ["accounts", "publishing", "analytics"]) {
    hooks[1]!.disabledResourceGroups = [blocked]
    await assert.rejects(() => checkWebhook(env, true, mock), /scope/)
  }
  assert.equal(writes, 1)
})
