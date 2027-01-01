import https from "node:https"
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
const numericId = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,31}$/.test(value)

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
  if (owner && !numericId(businessId)) throw new MetaGraphError("response")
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
  if (!numericId(businessId)) return Promise.reject(new MetaGraphError("input"))
  return inventory(config, token, signal, fetchImpl, businessId)
}

// Graph code 100 can mean an unavailable object, missing access, or an
// unsupported edge. None of those is a successful empty portfolio response.
export class PortfolioLookupUnavailable extends MetaGraphError {
  constructor() { super("unavailable") }
}

// A research consent never discovers other portfolios. Check the selected
// account first. If Graph hides its owner, only the Page's own portfolio can
// establish the link. A contradictory owner or status is always definitive.
export async function verifyAudienceLink(config: Pick<MetaConfig,"appSecret"|"version">, token: string,
  businessId: string, accountId: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if(!numericId(accountId)||!numericId(businessId))throw new MetaGraphError("input")
  await verifyAdsRead(config,token,signal,fetchImpl)
  const target="act_"+accountId
  const url=new URL("https://graph.facebook.com/"+config.version+"/"+target)
  url.searchParams.set("fields","id,account_status,business{id}")
  url.searchParams.set("appsecret_proof",createHmac("sha256",config.appSecret).update(token).digest("hex"))
  const response=await fetchImpl(url,{method:"GET",cache:"no-store",redirect:"manual",credentials:"omit",
    headers:{Accept:"application/json",Authorization:"Bearer "+token},signal})
  const body=await payload(response)
  signal.throwIfAborted()
  if(response.status===200&&!("error" in body)){
    if("paging" in body||body.id!==target||(body.account_id!==undefined&&body.account_id!==accountId)||
      body.account_status!==1||(body.owner!=null&&body.owner!==businessId))return false
    if(body.business!=null)return record(body.business).id===businessId
  }else{
    const code=body.error==null?undefined:record(body.error).code
    if(response.status===401||code===190||code===102)throw new MetaGraphError("denied")
    if(code!==100&&code!==10&&code!==200)throw new MetaGraphError("unavailable")
  }
  const own=await listOwnedAdAccounts(config,token,businessId,signal,fetchImpl)
  return own.some(row=>row.id===accountId&&row.businessId===businessId&&row.status===1)
}

/** Verify this particular ad grant before interpreting an empty list. Never
 * infer it from a previous Page or Instagram authorization. */
export async function verifyAdsRead(config: Pick<MetaConfig, "appSecret" | "version">,
  token: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<void> {
  const permission = "ads_read"
  if (!opaque(config.appSecret) || typeof config.version !== "string" || !/^v[1-9]\d\.0$/.test(config.version))
    throw new MetaGraphError("configuration")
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
    signal.throwIfAborted()
    if (response.status === 401 || response.status === 403) throw new MetaGraphError("permissions")
    if (body.error != null) {
      const code = record(body.error).code
      if (code === 190 || code === 102 || code === 10 || code === 200) throw new MetaGraphError("permissions")
    }
    if (response.status !== 200 || "error" in body || !Array.isArray(body.data) || body.data.length > 100 ||
        (body.paging != null && record(body.paging).next != null)) throw new MetaGraphError("response")
    const grants = body.data.map(record).filter(row => row.permission === permission)
    if (grants.length !== 1 || grants[0]?.status !== "granted") throw new MetaGraphError("permissions")
  } catch (error) {
    if (error instanceof MetaGraphError) throw error
    throw new MetaGraphError("unavailable")
  }
}

export type AdManagementCheck = "verified" | "permission" | "account" | "task" | "inconclusive" |
  "inspection" | "invalid" | "scope" | "asset" | "accountAccess" | "accountObject" | "accountFeature" | "owner" | "tasks"

type BusinessConfig = Pick<MetaConfig, "appId" | "appSecret" | "version">
export type InspectionTransport = (url: URL, options: {
  method: "GET"; signal: AbortSignal; headers: Record<string, string>
}) => Promise<Response>

// Graph's debug_token endpoint requires input_token in the request target.
// Keep it out of Next fetch tracing, request caches and error messages.
// Only the fixed Graph host is called. No redirects, retries or body logging.
const inspectDirect: InspectionTransport = (url, { signal, headers }) => new Promise((resolve, reject) => {
  const fail = () => reject(new MetaGraphError("unavailable"))
  const request = https.get({
    hostname: "graph.facebook.com", port: 443, path: url.pathname + url.search,
    agent: false, signal, headers, timeout: 8000
  }, response => {
    const chunks: Buffer[] = []
    let size = 0
    response.on("error", fail)
    response.on("aborted", fail)
    if (response.statusCode !== 200 || Number(response.headers["content-length"]) > maxBytes) {
      response.destroy()
      return fail()
    }
    response.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        response.destroy()
        return fail()
      }
      chunks.push(chunk)
    })
    response.on("end", () => {
      if (!response.complete || signal.aborted || size > maxBytes) return fail()
      resolve(new Response(Buffer.concat(chunks)))
    })
  })
  request.on("error", fail)
  request.on("timeout", () => { request.destroy(); fail() })
})

async function inspectGrant(config: BusinessConfig, token: string, accountId: string, signal: AbortSignal,
  inspect: InspectionTransport): Promise<"granted" | "scope" | "inspection" | "invalid" | "asset"> {
  const url = new URL("https://graph.facebook.com/" + config.version + "/debug_token")
  url.searchParams.set("input_token", token)
  const appToken = config.appId + "|" + config.appSecret
  const response = await inspect(url, { method: "GET", signal,
    headers: { Accept: "application/json", Authorization: "Bearer " + appToken, "Cache-Control": "no-store" } })
  const body = await payload(response)
  if (response.status !== 200 || "error" in body || "paging" in body) return "inspection"
  const data = record(body.data)
  if (data.is_valid === false || data.app_id !== config.appId || data.error != null) return "invalid"
  if (data.is_valid !== true || !Number.isSafeInteger(data.expires_at)) return "inspection"
  const now = Math.floor(Date.now() / 1000)
  if (Number(data.expires_at) <= now || (data.data_access_expires_at != null && data.data_access_expires_at !== 0 &&
      (!Number.isSafeInteger(data.data_access_expires_at) || Number(data.data_access_expires_at) <= now))) return "invalid"
  if (!Array.isArray(data.scopes) || data.scopes.length > 100 ||
      !data.scopes.every(scope => typeof scope === "string")) return "inspection"
  if (data.scopes.filter(scope => scope === "ads_management").length !== 1) return "scope"
  // The Business Login asset picker and account check also apply when Graph
  // omits granular targets. Never round a numeric identifier.
  if (data.granular_scopes != null) {
    if (!Array.isArray(data.granular_scopes) || data.granular_scopes.length > 100) return "inspection"
    const grants = data.granular_scopes.map(record).filter(entry => entry.scope === "ads_management")
    if (grants.length > 1) return "asset"
    const ids = grants[0]?.target_ids
    if (ids != null) {
      if (!Array.isArray(ids) || ids.length !== 1) return "asset"
      const id = Number.isSafeInteger(ids[0]) ? String(ids[0]) : ids[0]
      if (id !== accountId && id !== "act_" + accountId) return "asset"
    }
  }
  return "granted"
}

/** The business integration is not a personal login. Inspect the issued grant
 * with the issuing app, then read exactly the pinned ad account with that grant.
 * Only finite outcomes may cross the callback boundary. */
export async function verifyAdManagement(config: BusinessConfig, token: string, businessId: string, accountId: string,
  signal: AbortSignal, fetchImpl: typeof fetch = fetch, inspect: InspectionTransport = inspectDirect): Promise<AdManagementCheck> {
  if (!numericId(businessId) || !numericId(accountId) || !numericId(config.appId) || !opaque(config.appSecret) ||
      !opaque(token) || !/^v[1-9]\d\.0$/.test(config.version) || signal.aborted) return "inconclusive"
  try {
    const result = await inspectGrant(config, token, accountId, signal, inspect)
    if (signal.aborted) return "inconclusive"
    if (result !== "granted") return result
  } catch {
    return signal.aborted ? "inconclusive" : "inspection"
  }
  // Some business grants cannot expand the related Business object. Read
  // account fields directly, always pinning the same exact numeric account.
  // A failed stage can never authorize a later one.
  const target = "act_" + accountId
  const proof = createHmac("sha256", config.appSecret).update(token).digest("hex")
  async function read(field: "account_status" | "user_tasks" | "owner"): Promise<
    { row: Record<string, unknown> } | { failure: Exclude<AdManagementCheck, "verified"> }
  > {
    signal.throwIfAborted()
    const url = new URL("https://graph.facebook.com/" + config.version + "/" + target)
    url.searchParams.set("fields", "id," + field)
    url.searchParams.set("appsecret_proof", proof)
    const response = await fetchImpl(url, { method: "GET", cache: "no-store", redirect: "manual", credentials: "omit",
      headers: { Accept: "application/json", Authorization: "Bearer " + token }, signal })
    const row = await payload(response)
    signal.throwIfAborted()
    const code = row.error == null ? undefined : record(row.error).code
    if (response.status === 401 || code === 190 || code === 102) return { failure: "invalid" }
    if (response.status === 403 || code === 10 || code === 100 || code === 200) {
      if (field === "owner") return { failure: "owner" }
      if (field === "user_tasks") return { failure: "tasks" }
      return { failure: code === 100 ? "accountObject" : code === 10 ? "accountFeature" : "accountAccess" }
    }
    if (response.status !== 200 || "error" in row || "paging" in row || !("id" in row)) return { failure: "inconclusive" }
    if (row.id !== target || (row.account_id !== undefined && row.account_id !== accountId) ||
        (row.business != null && record(row.business).id !== businessId) ||
        (row.owner != null && row.owner !== businessId) ||
        (row.account_status !== undefined && row.account_status !== 1)) return { failure: "account" }
    return { row }
  }
  try {
    const status = await read("account_status")
    if ("failure" in status) return status.failure
    if (status.row.account_status !== 1) return "inconclusive"
    const roles = await read("user_tasks")
    if ("failure" in roles) return roles.failure
    const tasks = roles.row.user_tasks
    if (!Array.isArray(tasks) || tasks.length > 64 ||
        !tasks.every(task => typeof task === "string" && /^[A-Z0-9_]{1,80}$/.test(task))) return "tasks"
    if (!tasks.includes("ADVERTISE") && !tasks.includes("MANAGE")) return "task"
    const ownership = await read("owner")
    if ("failure" in ownership) return ownership.failure
    if (!numericId(ownership.row.owner)) return "owner"
    return ownership.row.owner === businessId ? "verified" : "account"
  } catch {
    return "inconclusive"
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
