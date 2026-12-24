import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHmac, randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { createServer } from "node:http"
import test, { type TestContext } from "node:test"
import { promisify } from "node:util"
import { Pool } from "pg"
import { PostgresSocialWebhookStore } from "../src/infrastructure/postgres/social-webhook-store"
import { createZernioClient } from "../src/infrastructure/zernio/client"
import { readZernioEnvironment } from "../src/infrastructure/zernio/environment"
import { createZernioWebhookHttp } from "../src/infrastructure/zernio/webhooks"
import { runAccountWebhookTick } from "../src/worker/account-webhooks"

const database = { skip: !process.env.DATABASE_URL }
const healthy = { id: "fb", platform: "facebook", profileId: "profile", status: "healthy", tokenValid: true,
  needsReconnect: false, canPost: true, canFetchAnalytics: true, analyticsSupported: true }
const missing = () => Response.json({ error: { code: "account_not_found" } }, { status: 404 })
const client = (handler: () => Promise<Response>) => createZernioClient(readZernioEnvironment({
  NODE_ENV: "test", ZERNIO_API_KEY: "test", ZERNIO_API_BASE_URL: "http://localhost:12345/v2",
}), { fetch: async (url, init) => {
  assert.equal(String(url), "http://localhost:12345/v2/accounts/fb/health")
  assert.equal(init?.method, "GET")
  return handler()
} })

async function setup(t: TestContext) {
  const schema = "account_hooks_" + randomUUID().replaceAll("-", "")
  const db = new Pool({ connectionString: process.env.DATABASE_URL })
  await db.query("CREATE SCHEMA " + schema)
  const isolated = new URL(process.env.DATABASE_URL!)
  isolated.searchParams.set("options", "-c search_path=" + schema)
  const pool = new Pool({ connectionString: isolated.href })
  t.after(async () => { await pool.end(); await db.query("DROP SCHEMA " + schema + " CASCADE"); await db.end() })
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema)
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, dir), "utf8"))
  }
  await pool.query(`INSERT INTO brands(id,created_at) VALUES ('brand',now());
    INSERT INTO social_provider_profiles(id,brand_id,provider,provider_profile_ref) VALUES ('p','brand','zernio','profile');
    INSERT INTO social_publishing_accounts(id,brand_id,channel,native_account_ref) VALUES ('a','brand','facebook','page');
    INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,
      provider_account_ref,connection_status,can_publish,can_fetch_analytics)
    VALUES ('b','a','brand','facebook','zernio','profile','fb','connected',true,true)`)
  const store = new PostgresSocialWebhookStore(pool)
  const secret = "local-test-only"
  const receive = createZernioWebhookHttp({ store, secret })
  const send = async (id: string, type: string, valid = true) => {
    const body = JSON.stringify({ apiVersion: 2, id, type, data: { object: { id: "fb" } } })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac("sha256", valid ? secret : "wrong").update(`${id}.${timestamp}.${body}`).digest("base64")
    const response = await receive(new Request("https://example.test/api/webhooks/zernio", {
      method: "POST", body, headers: { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": "v1," + signature },
    }))
    assert.equal(response.status, valid ? 204 : 400)
    // Make the freshly inserted event due even when Node's clock rounds down to milliseconds.
    if (valid) await pool.query("UPDATE social_provider_webhook_events SET next_attempt_at=now()-interval '1 second' WHERE event_id=$1", [id])
  }
  const state = async () => (await pool.query("SELECT * FROM social_provider_account_bindings WHERE id='b'")).rows[0]
  const event = async (id: string) => (await pool.query("SELECT * FROM social_provider_webhook_events WHERE event_id=$1", [id])).rows[0]
  return { pool, isolated, store, send, state, event }
}

test("Account-only worker consumes a verified event once, leaves other queues alone and trusts fresh health", database, async t => {
  const { pool, store, send, state, event } = await setup(t)
  await send("bad", "account.disconnected", false)
  assert.equal(await event("bad"), undefined)
  await send("post", "post.published")
  await send("analytics", "analytics.synced")
  await store.receive({ provider: "other", eventType: "account.connected", eventId: "other", payloadHash: "0".repeat(64), payload: {} })
  await send("one", "account.connected")
  await send("one", "account.connected")
  let calls = 0
  const api = client(async () => { calls++; return missing() })
  const results = await Promise.all(Array.from({ length: 4 }, () => runAccountWebhookTick(pool, api)))
  assert.deepEqual(results.sort(), ["idle", "idle", "idle", "processed"])
  assert.equal(calls, 1)
  const after = await state()
  assert.equal(after.connection_status, "disconnected")
  assert.equal(after.can_publish, false)
  assert.equal(after.can_fetch_analytics, false)
  assert.equal((await event("one")).status, "processed")
  for (const id of ["post", "analytics", "other"]) assert.equal((await event(id)).processing_attempts, 0)
  await send("two", "account.disconnected")
  assert.equal(await runAccountWebhookTick(pool, client(async () => Response.json(healthy))), "processed")
  assert.equal((await state()).connection_status, "connected")
  assert.equal((await store.claim(new Date(Date.now() + 1000), 1000))?.eventId, "post")
})

test("Wrong profile or concurrent reconnect cannot apply stale state. Retries back off and stop", database, async t => {
  const { pool, state, event, send } = await setup(t)
  await send("stale", "account.disconnected")
  const run = (handler: () => Promise<Response>) => runAccountWebhookTick(pool, client(handler))
  assert.equal(await run(async () => Response.json({ ...healthy, profileId: "wrong", tokenValid: false })), "retry")
  assert.equal((await state()).connection_status, "connected")
  assert.equal((await event("stale")).status, "pending")
  assert.equal(await run(async () => missing()), "idle")
  await pool.query("UPDATE social_provider_webhook_events SET next_attempt_at=now()-interval '1 second'")
  assert.equal(await run(async () => {
    await pool.query("UPDATE social_provider_account_bindings SET updated_at=clock_timestamp(),can_publish=false")
    return missing()
  }), "retry")
  assert.equal((await state()).connection_status, "connected")
  assert.equal((await state()).can_publish, false)
  assert.equal((await event("stale")).status, "pending")
  await pool.query("UPDATE social_provider_webhook_events SET next_attempt_at=now()-interval '1 second', processing_attempts=7")
  assert.equal(await run(async () => Response.json({ error: { code: "not_authorized" } }, { status: 404 })), "failed")
  assert.equal((await event("stale")).status, "failed")
  assert.equal((await event("stale")).last_error_code, "accountRefreshFailed")
  assert.equal((await state()).connection_status, "connected")
})

test("Lost lease cannot commit a health change. Expired receipts are reclaimed", database, async t => {
  const { pool, store, state, event, send } = await setup(t)
  await send("race", "account.disconnected")
  const run = (handler: () => Promise<Response>) => runAccountWebhookTick(pool, client(handler))
  await assert.rejects(run(async () => {
    await pool.query("UPDATE social_provider_webhook_events SET lease_until=now()-interval '1 second'")
    assert.equal((await store.claimZernioAccount(new Date(), 30_000))?.processingAttempts, 2)
    return missing()
  }), /lease lost/)
  assert.equal((await state()).connection_status, "connected")
  assert.equal((await event("race")).status, "processing")
  await pool.query("UPDATE social_provider_webhook_events SET lease_until=now()-interval '1 second'")
  assert.equal(await run(async () => missing()), "processed")
  assert.equal((await state()).connection_status, "disconnected")
})

test("Timer entry point runs with publishing disabled and no signing secrets. Only GET health can leave", database, async t => {
  const { isolated, send, state } = await setup(t)
  await send("event", "account.disconnected")
  const calls: string[] = []
  const server = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    res.writeHead(404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: { code: "account_not_found" } }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const run = (enabled: boolean) => promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/account-webhooks.mts"], {
    env: { NODE_ENV: "test", DATABASE_URL: isolated.href, ZERNIO_API_KEY: "test", SOCIAL_PUBLISHING_ENABLED: String(enabled),
      ZERNIO_API_BASE_URL: "http://127.0.0.1:" + address.port + "/v2" },
  })
  await assert.rejects(run(true), /ACCOUNT_WEBHOOKS_ERROR/)
  assert.deepEqual(calls, [])
  const result = await run(false)
  assert.equal(result.stdout.trim(), "ACCOUNT_WEBHOOKS processed=1 ignored=0 retry=0 failed=0")
  assert.equal(result.stderr, "")
  assert.deepEqual(calls, ["GET /v2/accounts/fb/health"])
  assert.equal((await state()).connection_status, "disconnected")
})
