import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { createZernioClient } from "../src/infrastructure/zernio/client"
import { readZernioEnvironment, type ZernioEnvironment } from "../src/infrastructure/zernio/environment"

const events = ["post.published", "post.failed", "post.partial", "post.cancelled", "post.platform.published",
  "post.platform.failed", "account.connected", "account.disconnected"]

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Unexpected webhook response")
  return value as Record<string, unknown>
}

/** Read-only by default. Never patch or remove subscriptions belonging to another deployment. */
export async function checkWebhook(env: ZernioEnvironment, register = false, fetcher = fetch) {
  const client = createZernioClient(env, { fetch: fetcher })
  const url = new URL("/api/webhooks/zernio", env.applicationOrigin)
  if (url.protocol !== "https:") throw Error("HTTPS required")
  const target = url.href
  const required = env.analyticsEnabled ? [...events, "analytics.synced"] : events
  const listing = record((await client.request({ method: "GET", path: "webhooks", query: { limit: "100" } })).data)
  if (!Array.isArray(listing.data) || record(listing.pagination).hasMore !== false) throw Error("Incomplete webhook list")
  const matching = listing.data.map(record).filter(h => h.url === target && h.isActive === true)
  const current = matching.filter(h => h.payloadVersion === 2)
  const legacy = matching.filter(h => h.payloadVersion === 1).length
  if (current.length > 1) throw Error("Multiple v2 hooks")
  if (!current.length && !register) return { state: "missing", legacy }
  const secret = env.webhookSecret
  if (!secret || secret.length < 24) throw Error("Configure a strong signing secret")
  let hook = current[0]
  if (!hook) {
    const idempotencyKey = "unda-hook-" + createHash("sha256").update(target).digest("hex")
    const result = await client.request({ method: "POST", path: "webhooks", idempotencyKey,
      body: { name: "UNDA Social v2", url: target, events: required, secret } })
    hook = record(result.data)
    if (result.status !== 201 || hook.secret !== secret) throw Error("Webhook creation not confirmed")
  }
  const subscribed = hook.events
  if (hook.url !== target || hook.isActive !== true || hook.payloadVersion !== 2 || hook.hasSecret !== true
    || !Array.isArray(subscribed) || !required.every(event => subscribed.includes(event))
    || [hook.profileIds, hook.accountIds].some(v => !Array.isArray(v) || v.length)
    || !Array.isArray(hook.disabledResourceGroups)
    || hook.disabledResourceGroups.some(group => typeof group !== "string" || ["publishing", "accounts", ...(env.analyticsEnabled ? ["analytics"] : [])].includes(group))
    || typeof hook.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(hook.id)) throw Error("Webhook scope or events need review")
  // Read credentials only for the exact target. Never log or persist a returned secret.
  if (current.length) {
    const credentials = record((await client.request({ method: "GET", path: `webhooks/${hook.id}/credentials` })).data)
    if (credentials.secret !== secret) throw Error("Signing key mismatch")
  }
  return { state: current.length ? "verified" : "created", legacy }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (args.length && (args.length !== 1 || args[0] !== "--register")) throw Error("Unsupported argument")
    const result = await checkWebhook(readZernioEnvironment(), args[0] === "--register")
    console.log("UNDA_ZERNIO_WEBHOOK", result.state, "active_v1=" + result.legacy)
    if (result.state === "missing") process.exitCode = 2
  } catch {
    console.error("Webhook check failed. Inspect API access, HTTPS origin, signing key and v2 subscription scope.")
    process.exitCode = 1
  }
}
