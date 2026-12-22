import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import type { ProviderWebhookStore } from "../../application/publishing/webhook-store"
import type { ProviderWebhookInterpretation } from "../../application/publishing/process-provider-webhooks"
import type { createZernioClient } from "./client"
import { object, postOutcome, readPost, reference } from "./post-response"

const text = (value: unknown, max: number) => typeof value === "string" && value.length > 0 && value.length <= max ? value : null
const postEvents = new Set(["post.published", "post.platform.published", "post.failed", "post.platform.failed",
  "post.cancelled", "post.scheduled", "post.partial"])

/** Resolve a truncated delivery in the worker, never on the HTTP acknowledgement path. */
export async function resolveZernioWebhook(payload: Readonly<Record<string, unknown>>, client: ReturnType<typeof createZernioClient>) {
  if (payload.apiVersion === 2 && payload.test !== true && payload.dataTruncated === true && postEvents.has(String(payload.type))) {
    const data = object(payload.data)
    const id = reference(object(data?.object)?.id)
    if (!id) throw new Error("Invalid post webhook")
    const response = await client.request({ method: "GET", path: `posts/${id}` })
    if (object(response.data)?.id !== id) throw new Error("Mismatched post webhook")
    return interpretZernioWebhook({ ...payload, dataTruncated: false, data: { ...data, object: response.data } })
  }
  return interpretZernioWebhook(payload)
}

export function interpretZernioWebhook(payload: Readonly<Record<string, unknown>>): ProviderWebhookInterpretation {
  const event = text(payload.type, 100)
  if (payload.apiVersion !== 2 || payload.test === true || !event) return { type: "ignored" }
  const data = object(payload.data)
  const resource = object(data?.object)
  if (event === "account.connected" || event === "account.disconnected") {
    const accountRef = reference(resource?.id)
    if (!accountRef) throw new Error("Invalid account webhook")
    return { type: "account", connected: event === "account.connected", providerAccountRef: accountRef }
  }
  // v2 account_sync names an account, not a profile. The analytics worker owns the scope.
  if (event === "analytics.synced") return { type: "analytics", providerProfileRef: null }
  if (!postEvents.has(event)) return { type: "ignored" }
  const post = readPost(resource)
  if (!post) return { type: "ignored" } // e.g. another product's multi-destination post
  if (event.startsWith("post.platform.") && (!data?.legId || data.legId !== post.leg.id)) throw new Error("Invalid post leg")
  const requestId = text(post.requestId, 255)
  const providerProfileRef = reference(post.profile)
  return { type: "reconciliation", channel: post.channel, providerAccountRef: post.account,
    ...(providerProfileRef ? { providerProfileRef } : {}),
    lookup: { provider: "zernio", providerPublicationRef: post.id, ...(requestId ? { requestId } : {}) },
    outcome: postOutcome(post) }
}

function signingKey(secret: string) {
  if (secret.startsWith("whsec_")) {
    const suffix = secret.slice(6)
    if (!suffix) throw new Error("Invalid Zernio webhook signing key")
    const key = Buffer.from(suffix, "base64")
    if (key.length && key.toString("base64").replace(/=+$/u, "") === suffix.replace(/=+$/u, "")) return key
  }
  return Buffer.from(secret, "utf8") // custom plaintext secret
}

async function boundedBody(request: Request, max: number) {
  const reader = request.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader) {
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > max) { await reader.cancel(); return null }
        chunks.push(chunk.value)
      }
    } finally { reader.releaseLock() }
  }
  return Buffer.concat(chunks)
}

export function createZernioWebhookHttp(deps: { readonly secret: string; readonly store: ProviderWebhookStore; readonly maxBodyBytes?: number }) {
  if (!deps.secret || /[\r\n\u0000]/u.test(deps.secret)) throw new Error("A valid Zernio webhook secret is required")
  const key = signingKey(deps.secret)
  const maxBodyBytes = deps.maxBodyBytes ?? 256_000
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > 1_000_000) throw new Error("Invalid webhook body limit")
  return async (request: Request): Promise<Response> => {
    const declared = request.headers.get("content-length")
    if (declared !== null && Number(declared) > maxBodyBytes) return new Response(null, { status: 413 })
    const eventId = text(request.headers.get("webhook-id"), 200)
    const sent = request.headers.get("webhook-timestamp")
    const signatures = request.headers.get("webhook-signature")
    if (!eventId || !sent || !signatures) return new Response(null, { status: 401 })
    if (!/^\d+$/u.test(sent) || Math.abs(Math.floor(Date.now() / 1000) - Number(sent)) > 300) return new Response(null, { status: 401 })
    const raw = await boundedBody(request, maxBodyBytes)
    if (!raw) return new Response(null, { status: 413 })
    // Standard Webhooks signs the exact bytes, even with multiple signatures during rotation.
    const expected = createHmac("sha256", key).update(`${eventId}.${sent}.`).update(raw).digest()
    const valid = signatures.split(/\s+/u).some(part => {
      if (!/^v1,[A-Za-z0-9+/]{43}=$/u.test(part)) return false
      const supplied = Buffer.from(part.slice(3), "base64")
      return supplied.length === expected.length && timingSafeEqual(supplied, expected)
    })
    if (!valid) return new Response(null, { status: 400 })
    let payload: Record<string, unknown> | null = null
    try { payload = object(JSON.parse(raw.toString("utf8"))) } catch { /* rejected below */ }
    const eventType = text(payload?.type, 100)
    if (!payload || payload.apiVersion !== 2 || payload.id !== eventId || !eventType || !object(payload.data)) return new Response(null, { status: 400 })
    if (payload.test === true) return new Response(null, { status: 204 })
    try {
      await deps.store.receive({ provider: "zernio", eventId, eventType, payloadHash: createHash("sha256").update(raw).digest("hex"), payload })
    } catch { return new Response(null, { status: 409 }) }
    return new Response(null, { status: 204 })
  }
}
