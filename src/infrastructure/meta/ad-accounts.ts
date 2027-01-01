import { createHmac } from "node:crypto"
import { MetaGraphError, type MetaConfig } from "./graph"

export type AdAccount = {
  id: string
  name: string
  currency: string
  timezone: string
  status: number
  businessId: string | null
  businessName: string | null
}

const fields = "id,name,currency,timezone_name,account_status"
const pageSize = 100
const maxBytes = 256 * 1024
const opaque = (s: unknown): s is string => typeof s === "string" && /^[!-~]{1,8192}$/.test(s)

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MetaGraphError("response")
  return value as Record<string, unknown>
}
function label(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 300 || /\p{Cc}/u.test(value))
    throw new MetaGraphError("response")
  return value
}
function account(value: unknown): AdAccount {
  const row = record(value)
  const { id, currency, timezone_name: timezone, account_status: status } = row
  const digits = typeof id === "string" && /^act_([1-9]\d{0,31})$/.exec(id)?.[1]
  if (!digits || (row.account_id !== undefined && row.account_id !== digits)
    || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)
    || typeof timezone !== "string" || !/^[A-Za-z0-9_+./-]{1,128}$/.test(timezone)
    || typeof status !== "number" || !Number.isSafeInteger(status) || status < 0)
    throw new MetaGraphError("response")
  const owner = row.business == null ? null : record(row.business)
  const businessId = owner ? owner.id : null
  if (owner && (typeof businessId !== "string" || !/^[1-9]\d{0,31}$/.test(businessId)))
    throw new MetaGraphError("response")
  return { id: digits, name: label(row.name), currency, timezone, status,
    businessId: typeof businessId === "string" ? businessId : null,
    businessName: owner?.name == null ? null : label(owner.name) }
}

async function payload(response: Response) {
  if (response.redirected || ![200, 400, 401, 403].includes(response.status)) {
    void response.body?.cancel().catch(() => undefined)
    throw new MetaGraphError("unavailable")
  }
  const reader = response.body?.getReader()
  if (!reader) throw new MetaGraphError("response")
  try {
    if (Number(response.headers.get("content-length")) > maxBytes) throw new MetaGraphError("limit")
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new MetaGraphError("limit")
      parts.push(value)
    }
    try { return record(JSON.parse(Buffer.concat(parts).toString("utf8"))) }
    catch { throw new MetaGraphError(response.status === 403 ? "permissions" : response.status === 401 ? "denied" : "response") }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Lists only the user's visible accounts. A missing portfolio never proves ownership. */
export async function listAdAccounts(config: Pick<MetaConfig, "appSecret" | "version">, token: string,
  signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<AdAccount[]> {
  return inventory(config, token, signal, fetchImpl)
}

/** The only caller-supplied identifier comes from the server's connected Page.
 * Ownership on this edge is implicit. An explicit contradiction invalidates the list. */
export function listOwnedAdAccounts(config: Pick<MetaConfig, "appSecret" | "version">, token: string,
  businessId: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<AdAccount[]> {
  if (typeof businessId !== "string" || !/^[1-9]\d{0,31}$/.test(businessId))
    return Promise.reject(new MetaGraphError("input"))
  return inventory(config, token, signal, fetchImpl, businessId)
}

// Graph code 100 can mean an unavailable object, missing access, or an
// unsupported edge. None of those is a successful empty portfolio response.
export class PortfolioLookupUnavailable extends MetaGraphError {
  constructor() { super("unavailable") }
}

/** Verify this particular ad grant before interpreting an empty list. Never
 * infer it from a previous Page or Instagram authorization. */
export async function verifyAdsRead(config: Pick<MetaConfig, "appSecret" | "version">,
  token: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!opaque(config.appSecret) || !/^v[1-9]\d\.0$/.test(config.version)) throw new MetaGraphError("configuration")
  if (!opaque(token)) throw new MetaGraphError("input")
  const url = new URL("https://graph.facebook.com/" + config.version + "/me/permissions")
  url.searchParams.set("fields", "permission,status")
  url.searchParams.set("limit", "100")
  url.searchParams.set("appsecret_proof", createHmac("sha256", config.appSecret).update(token).digest("hex"))
  try {
    signal.throwIfAborted()
    const response = await fetchImpl(url, { method: "GET", cache: "no-store", redirect: "manual", credentials: "omit",
      headers: { Accept: "application/json", Authorization: "Bearer " + token }, signal })
    const body = await payload(response)
    if (response.status === 401 || response.status === 403) throw new MetaGraphError("permissions")
    if (response.status !== 200 || "error" in body || !Array.isArray(body.data) || body.data.length > 100 ||
        (body.paging != null && record(body.paging).next != null)) throw new MetaGraphError("response")
    const grants = body.data.map(record).filter(row => row.permission === "ads_read")
    if (grants.length !== 1 || grants[0]?.status !== "granted") throw new MetaGraphError("permissions")
  } catch (error) {
    if (error instanceof MetaGraphError) throw error
    throw new MetaGraphError("unavailable")
  }
}

async function inventory(config: Pick<MetaConfig, "appSecret" | "version">, token: string,
  signal: AbortSignal, fetchImpl: typeof fetch, businessId?: string): Promise<AdAccount[]> {
  if (!opaque(config.appSecret) || !/^v[1-9]\d\.0$/.test(config.version)) throw new MetaGraphError("configuration")
  if (!opaque(token)) throw new MetaGraphError("input")
  const proof = createHmac("sha256", config.appSecret).update(token).digest("hex")
  let withBusiness = !businessId
  const edge = businessId ? businessId + "/owned_ad_accounts" : "me/adaccounts"
  async function read(after?: string): Promise<Record<string, unknown>> {
    const url = new URL("https://graph.facebook.com/" + config.version + "/" + edge)
    url.searchParams.set("fields", withBusiness ? fields + ",business{id,name}" : fields)
    url.searchParams.set("limit", String(pageSize))
    url.searchParams.set("appsecret_proof", proof)
    if (after) url.searchParams.set("after", after)
    try {
      signal.throwIfAborted()
      const res = await fetchImpl(url, { method: "GET", redirect: "manual", cache: "no-store", credentials: "omit", signal,
        headers: { Accept: "application/json", Authorization: "Bearer " + token } })
      const body = await payload(res)
      if (res.status === 200 && !("error" in body)) return body
      const error = body.error == null ? {} : record(body.error)
      if (res.status === 401 || error.code === 190 || error.code === 102) throw new MetaGraphError("denied")
      if (res.status === 403 || error.code === 10 || error.code === 200) {
        // Retry the same page once without the optional owner field. Never use
        // this fallback for an ads permission error, expired token or outage.
        if (withBusiness && typeof error.message === "string" && /\bbusiness(?:_management)?\b/i.test(error.message)
            && !/\bads_(?:read|management)\b/i.test(error.message)) {
          withBusiness = false
          return read(after)
        }
        throw new MetaGraphError("permissions")
      }
      if (businessId && !after && [100, 12, 803].some(code => code === error.code))
        throw new PortfolioLookupUnavailable()
      throw new MetaGraphError("unavailable")
    } catch (error) {
      if (error instanceof MetaGraphError) throw error
      throw new MetaGraphError("unavailable")
    }
  }

  const accounts = new Map<string, AdAccount>()
  const cursors = new Set<string>()
  let after: string | undefined
  for (let i = 0; i < 10; i++) {
    const result = await read(after)
    if (!Array.isArray(result.data) || result.data.length > pageSize) throw new MetaGraphError("response")
    for (const item of result.data) {
      const row = account(item)
      if (accounts.has(row.id)) throw new MetaGraphError("response")
      if (businessId && row.businessId && row.businessId !== businessId) throw new MetaGraphError("mismatch")
      accounts.set(row.id, businessId ? { ...row, businessId } : row)
    }
    // Graph's next URL can contain credentials. Only use the opaque cursor.
    const paging = result.paging == null ? null : record(result.paging)
    if (paging?.next == null) return [...accounts.values()]
    const cursor = record(paging.cursors).after
    if (typeof paging.next !== "string" || !paging.next || !opaque(cursor) || cursor.length > 2048 || cursors.has(cursor))
      throw new MetaGraphError("response")
    cursors.add(cursor)
    after = cursor
  }
  throw new MetaGraphError("limit")
}
