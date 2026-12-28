import { createHmac } from "node:crypto"
import { inspectOmniVideo, inspectNormalizedVideo } from "../omni/mp4"
import { FacebookError, type FacebookResult } from "./facebook"

type Row = Record<string, unknown>
export type FacebookReelStatus = { state: "processing" | "published" | "failed"; url: string | null }
export type FacebookReelMetrics = Omit<FacebookResult, "permalink">
const object = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value)
const numeric = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,31}$/.test(value)
const opaque = (value: unknown): value is string => typeof value === "string" && /^[!-~]{1,8192}$/.test(value)
function fail(kind: FacebookError["kind"]): never { throw new FacebookError(kind) }
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null

function reactions(value: unknown): number | null {
  if (!object(value) || !Object.keys(value).length) return null
  let total = 0
  for (const [name, n] of Object.entries(value)) {
    const amount = count(n)
    if (amount === null || !/^REACTION_(LIKE|LOVE|WOW|HAHA|CARE|SAD|ANGRY)$/.test(name)) return null
    total += amount
  }
  return count(total)
}

// A 64-bit receipt must survive JSON parsing unchanged. On runtimes without
// source-aware revivers, only accept numbers that can round-trip exactly.
function ids(key: string, value: unknown, context?: { source?: string }) {
  if (!["id", "video_id", "post_id"].includes(key) || typeof value !== "number") return value
  if (context?.source !== undefined) return numeric(context.source) ? context.source : null
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null
}

async function readReceipt(response: Response): Promise<Row> {
  const reader = response.body?.getReader()
  if (!reader) return fail("unavailable")
  const limit = 64 * 1024
  try {
    if (response.redirected || Number(response.headers.get("content-length")) > limit) return fail("unavailable")
    const parts: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.length
      if (bytes > limit) return fail("unavailable")
      parts.push(next.value)
    }
    const json: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"), ids)
    return object(json) ? json : fail("unavailable")
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

// https://developers.facebook.com/docs/video-api/guides/reels-publishing/
// Only explicit user-approved, validated private MP4s go through this
// adapter. The caller owns Page verification, durable claims and reconciliation.
export function facebookReelProvider(version: string, transport: typeof fetch = fetch, appSecret = process.env.META_APP_SECRET) {
  if (version !== "v27.0" || (appSecret !== undefined && !opaque(appSecret))) return fail("configuration")
  const graph = "https://graph.facebook.com/" + version + "/"
  const uploadRoot = "https://rupload.facebook.com/video-upload/"

  async function request(token: string, path: string, payload?: URLSearchParams | Buffer) {
    if (!opaque(token)) return fail("input")
    const binary = Buffer.isBuffer(payload)
    const write = payload !== undefined
    const target = new URL((binary ? uploadRoot + version + "/" : graph) + path)
    if (!binary && appSecret)
      target.searchParams.set("appsecret_proof", createHmac("sha256", appSecret).update(token).digest("hex"))
    const headers = new Headers({ Accept: "application/json", Authorization: (binary ? "OAuth " : "Bearer ") + token })
    const init: RequestInit = {
      headers, method: write ? "POST" : "GET", cache: "no-store", credentials: "omit",
      redirect: "error", signal: AbortSignal.timeout(binary ? 45_000 : 14_000),
    }
    if (binary) {
      headers.set("content-type", "application/octet-stream")
      headers.set("offset", "0")
      headers.set("file_size", String(payload.byteLength))
      init.body = new Uint8Array(payload)
    } else if (payload) init.body = payload
    let response: Response, data: Row
    try {
      response = await transport(target, init)
      data = await readReceipt(response)
    } catch {
      // A lost write receipt never authorizes a second upload or publication.
      return fail(write ? "unknown" : "unavailable")
    }
    if (response.status === 200 && !("error" in data)) return data
    const error = object(data.error) ? data.error : {}
    const rejected = [400, 401, 403].includes(response.status) && Number.isSafeInteger(error.code) &&
      Number(error.code) > 0 && (error.is_transient === false || error.is_transient === undefined) &&
      !("id" in data || "post_id" in data || "video_id" in data || data.success === true)
    if (write) return fail(rejected ? "denied" : "unknown")
    if (rejected && (error.code === 190 || error.code === 102)) return fail("expired")
    if (rejected && (error.code === 10 || error.code === 200 || response.status === 403)) return fail("permissions")
    return fail("unavailable")
  }

  async function start(token: string, pageId: string): Promise<{ id: string }> {
    if (!numeric(pageId)) return fail("input")
    const response = await request(token, pageId + "/video_reels", new URLSearchParams({ upload_phase: "start" }))
    const id = response.video_id
    // The guide shows both unversioned and versioned upload paths. Never
    // forward the credential to a URL supplied by a remote response.
    if (!numeric(id) || response.success === false || (response.upload_url !== uploadRoot + id &&
      response.upload_url !== uploadRoot + version + "/" + id)) return fail("unknown")
    return { id }
  }

  async function upload(token: string, id: string, video: Buffer, original = false): Promise<void> {
    if (!numeric(id) || !Buffer.isBuffer(video) || video.byteLength > 48 * 1024 * 1024) return fail("input")
    try { if (original) inspectNormalizedVideo(video); else inspectOmniVideo(video) } catch { return fail("input") }
    const response = await request(token, id, video)
    if (response.success !== true || ("video_id" in response && response.video_id !== id)) return fail("unknown")
  }

  async function finish(token: string, pageId: string, id: string, description: string, aiGenerated = true): Promise<void> {
    if (!numeric(id) || !numeric(pageId) || typeof description !== "string" || description.length > 10000 ||
        [...description].length > 5000 || description.includes("\0") || /[\ud800-\udfff]/u.test(description)) return fail("input")
    const body = new URLSearchParams({
      upload_phase: "finish", video_state: "PUBLISHED", video_id: id,
    })
    if (aiGenerated) body.set("is_ai_generated", "true")
    if (description) body.set("description", description)
    const response = await request(token, pageId + "/video_reels", body)
    if (response.success !== true || ("video_id" in response && response.video_id !== id)) return fail("unknown")
    // An accepted finish is asynchronous. Only status can establish publication.
  }

  async function status(token: string, id: string, pageId?: string): Promise<FacebookReelStatus> {
    if (!numeric(id) || (pageId !== undefined && !numeric(pageId))) return fail("input")
    const fields = pageId ? "id,status,from{id}" : "id,status"
    const data = await request(token, id + "?" + new URLSearchParams({ fields }))
    if (data.id !== id || (pageId && (!object(data.from) || data.from.id !== pageId))) return fail("mismatch")
    const state = data.status
    if (!object(state) || typeof state.video_status !== "string") return fail("unavailable")
    const phases = [state.uploading_phase, state.processing_phase, state.publishing_phase]
    if (phases.some(p => p != null && !object(p))) return fail("unavailable")
    const publishing = object(state.publishing_phase) ? state.publishing_phase : {}
    // Meta's examples use both "complete" and "completed". A phase can
    // include an error even when its progress still reads "not_started".
    const failure = (s: unknown) => s === "error" || s === "failed" || s === "upload_failed" || s === "expired"
    const failed = failure(state.video_status) || failure(publishing.publish_status) ||
      phases.some(p => object(p) && (failure(p.status) || !!p.error ||
        (Array.isArray(p.errors) ? p.errors.length > 0 : !!p.errors)))
    if (failed) {
      if (publishing.publish_status === "published") return fail("unavailable")
      return { state: "failed", url: null }
    }
    if (state.video_status === "ready" && publishing.publish_status === "published" &&
        phases.every(p => p == null || (object(p) && (p.status === "complete" || p.status === "completed")))) {
      // The Reel URL is derived from the verified receipt, never from a
      // provider-supplied link, which could include credentials or redirects.
      return { state: "published", url: "https://www.facebook.com/reel/" + id + "/" }
    }
    if (!["uploading", "upload_complete", "processing", "ready"].includes(state.video_status)) return fail("unavailable")
    return { state: "processing", url: null }
  }

  // https://developers.facebook.com/docs/graph-api/reference/video/video_insights/
  // A Reel receipt is a video ID. Never derive a Page post ID from it.
  async function metrics(token: string, id: string, pageId: string): Promise<FacebookReelMetrics | null> {
    if (!numeric(pageId)) return fail("input")
    if ((await status(token, id, pageId)).state !== "published") return null
    const optional = async (path: string) => {
      try { return await request(token, path) } catch (e) {
        if (e instanceof FacebookError && (e.kind === "permissions" || e.kind === "unavailable")) return null
        throw e
      }
    }
    const insight = async (metric: string) => {
      const payload = await optional(id + "/video_insights?" + new URLSearchParams({ metric, period:"lifetime" }))
      if (!Array.isArray(payload?.data)) return null
      const rows = payload.data.filter(row => object(row) && row.name === metric && row.period === "lifetime")
      const row = rows[0]
      if (rows.length !== 1 || !object(row) || !Array.isArray(row.values) || row.values.length !== 1 ||
          !object(row.values[0]) || (row.id != null && row.id !== id + "/video_insights/" + metric + "/lifetime")) return null
      return row.values[0].value
    }
    // Keep individual results independent of unavailable or retired metrics.
    const [plays, reach, breakdown, actions] = await Promise.all([
      insight("fb_reels_total_plays"), insight("post_impressions_unique"),
      insight("post_video_likes_by_reaction_type"), insight("post_video_social_actions"),
    ])
    let comments = object(actions) ? count(actions.COMMENT) : null
    if (comments === null) {
      // Some Page grants expose video comment counts but no Video Insights.
      // Request a summary with zero records, never text or commenter profiles.
      const data = await optional(id + "?" + new URLSearchParams({ fields:"id,from{id},comments.limit(0).summary(true)" }))
      if (data && (data.id !== id || !object(data.from) || data.from.id !== pageId)) return fail("mismatch")
      if (object(data?.comments) && object(data.comments.summary)) comments = count(data.comments.summary.total_count)
    }
    const measured = { views:count(plays), reach:count(reach), reactions:reactions(breakdown),
      shares:object(actions) ? count(actions.SHARE) : null, comments }
    return Object.values(measured).some(value => value !== null) ? measured : null
  }

  return { start, upload, finish, status, metrics }
}
