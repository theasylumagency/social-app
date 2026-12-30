import { legacyClipSeconds } from "../../blueprints/social/reels/duration"
import https from "node:https"
import { omniMeter, type OmniMeter } from "./meter"

export const omniModel = "gemini-omni-1.2-flash"
type Failure = "configuration" | "invalid_input" | "transport" | "provider" | "invalid_output"

export class OmniError extends Error implements OmniMeter {
  readonly usage: Record<string, unknown>
  readonly costUsd: number | null
  constructor(readonly code: Failure, readonly httpStatus: number | null = null, meter?: OmniMeter) {
    super("omni_" + code)
    this.usage = meter?.usage ?? {}
    this.costUsd = meter?.costUsd ?? null
  }
}

const MiB = 1024 * 1024
// One request only. Keep IPv4 local to this host, preserve TLS verification,
// never follow redirects, log headers, or retry an uncertain paid POST.
export async function call(body?: Buffer, mode: "render" | "observe" = "render", seconds = legacyClipSeconds): Promise<Record<string, unknown>> {
  const key = process.env.GEMINI_API_KEY
  if (!key || !/^(?:AQ\.|AIza)[A-Za-z0-9_.-]{20,512}={0,2}$/.test(key)) throw new OmniError("configuration")
  const limit = body && mode === "render" ? 64 * MiB : MiB
  const timeout = !body ? 12_000 : mode === "render" ? 900_000 : 120_000
  try {
    const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
      const req = https.request({
        hostname: "generativelanguage.googleapis.com", family: 4, agent: false, rejectUnauthorized: true,
        method: body ? "POST" : "GET", path: body ? "/v1beta/interactions" : "/v1beta/models/" + omniModel,
        signal: AbortSignal.timeout(timeout),
        headers: { "x-goog-api-key": key, ...(body && { "content-type": "application/json", "content-length": body.length }) },
      }, resolve)
      req.once("error", reject)
      req.end(body)
    })
    const status = response.statusCode ?? 0
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const part of response) {
      bytes += part.length
      if (bytes > (status === 200 ? limit : 64 * 1024)) throw new OmniError(status === 200 ? "invalid_output" : "provider", status)
      chunks.push(part)
    }
    let doc
    try { doc = JSON.parse(Buffer.concat(chunks,bytes).toString("utf8")) }
    catch { throw new OmniError(status === 200 ? "invalid_output" : "provider", status) }
    if (status !== 200 || doc?.error || doc?.errors?.length || (doc?.status && doc.status !== "completed")) {
      throw new OmniError("provider", status, omniMeter(doc?.usage, mode, seconds))
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new OmniError("invalid_output", status)
    return doc
  } catch (error) {
    if (error instanceof OmniError) throw error
    throw new OmniError("transport")
  }
}
