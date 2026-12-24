import { createHmac } from "node:crypto"

export type MetaConfig = {
  appId: string
  appSecret: string
  configId: string
  businessId?: string
  version: string
  redirectUri: string
}

export type MetaPage = { id: string; name: string; tasks: string[] }

/** Never include OAuth material, URLs, upstream errors, or raw Graph objects. */
export class MetaGraphError extends Error {
  constructor(readonly code: "configuration" | "input" | "response" | "unavailable" | "denied" | "mismatch" | "limit" | "permissions" | "empty") {
    super("Facebook request failed: " + code)
    this.name = "MetaGraphError"
  }
}

const numericId = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,31}$/.test(x)
const opaque = (x: unknown): x is string => typeof x === "string" && /^[\x21-\x7e]{1,8192}$/.test(x)
const maxBytes = 256 * 1024
const pageSize = 100

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MetaGraphError("response")
  return value as Record<string, unknown>
}

function pageName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 300 || /[\r\n\t]/.test(value)) {
    throw new MetaGraphError("response")
  }
  return value
}

async function readBody(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw new MetaGraphError("response")
  try {
    const parts: Uint8Array[] = []
    let size = 0
    if (Number(response.headers.get("content-length")) > maxBytes) throw new MetaGraphError("limit")
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new MetaGraphError("limit")
      parts.push(value)
    }
    const payload = object(JSON.parse(Buffer.concat(parts).toString("utf8")))
    if ("error" in payload) throw new MetaGraphError("denied")
    return payload
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Read-only pilot. The only POST is the server-to-server authorization code exchange.
 * The trusted caller chooses a fixed registered callback and a User token configuration.
 * It must validate the single-use state and session before calling exchange. */
export function createMetaClient(config: MetaConfig, fetchImpl: typeof fetch = fetch) {
  const { appId, appSecret, configId, businessId, version, redirectUri } = config
  if (!numericId(appId) || !numericId(configId) || !opaque(appSecret)
    || (businessId !== undefined && !numericId(businessId))
    || !/^v[1-9]\d\.0$/.test(version) || redirectUri !== "https://app.unda.pro/api/meta/callback") {
    throw new MetaGraphError("configuration")
  }
  const graph = "https://graph.facebook.com/" + version + "/"

  async function request(url: URL, init: RequestInit) {
    try {
      const result = await fetchImpl(url, { ...init, redirect: "manual", cache: "no-store", credentials: "omit" })
      if (result.status !== 200 || result.redirected) {
        void result.body?.cancel().catch(() => undefined)
        throw new MetaGraphError([400, 401, 403].includes(result.status) ? "denied" : "unavailable")
      }
      return await readBody(result)
    } catch (error) {
      if (error instanceof MetaGraphError) throw error
      throw new MetaGraphError("unavailable")
    }
  }

  async function get(path: string, fields: string, token: string, signal: AbortSignal, after?: string) {
    if (!opaque(token)) throw new MetaGraphError("input")
    const url = new URL(graph + path)
    url.searchParams.set("fields", fields)
    if (path === "me/accounts" || path.endsWith("/owned_pages")) url.searchParams.set("limit", String(pageSize))
    if (after) url.searchParams.set("after", after)
    url.searchParams.set("appsecret_proof", createHmac("sha256", appSecret).update(token).digest("hex"))
    return request(url, { method: "GET", signal, headers: { Accept: "application/json", Authorization: "Bearer " + token } })
  }

  async function list(token: string, signal: AbortSignal, portfolio = false) {
    if (portfolio && !businessId) throw new MetaGraphError("configuration")
    const path = portfolio ? businessId + "/owned_pages" : "me/accounts"
    const pages = new Map<string, MetaPage>()
    const cursors = new Set<string>()
    let after: string | undefined
    for (let i = 0; i < 10; i++) {
      const result = await get(path, portfolio ? "id,name" : "id,name,tasks", token, signal, after)
      if (!Array.isArray(result.data) || result.data.length > pageSize) throw new MetaGraphError("response")
      for (const entry of result.data) {
        const { id, name, tasks: supplied } = object(entry)
        const tasks = portfolio ? [] : supplied
        if (!numericId(id) || pages.has(id) || !Array.isArray(tasks) || tasks.length > 64 ||
          !tasks.every(task => typeof task === "string" && /^[A-Z0-9_]{1,80}$/.test(task))) {
          throw new MetaGraphError("response")
        }
        pages.set(id, { id, name: pageName(name), tasks: [...new Set<string>(tasks)] })
      }
      // Treat next only as a continuation flag. Graph's URL may contain sensitive parameters.
      if (result.paging == null) return [...pages.values()]
      const paging = object(result.paging)
      if (paging.next == null) return [...pages.values()]
      const cursor = object(paging.cursors).after
      if (typeof paging.next !== "string" || !paging.next || !opaque(cursor) ||
        cursor.length > 2048 || cursors.has(cursor)) throw new MetaGraphError("response")
      cursors.add(cursor)
      after = cursor
    }
    throw new MetaGraphError("limit")
  }

  // Business discovery never asks Graph for a known Page to compensate for
  // a missing list. The allowlist is applied only to provider-discovered IDs.
  async function discover(token: string, signal: AbortSignal) {
    const grants = await get("me/permissions", "permission,status", token, signal)
    if (!Array.isArray(grants.data)) throw new MetaGraphError("response")
    const rows = grants.data.map(object)
    for (const scope of ["pages_show_list", "pages_read_engagement", "business_management"]) {
      const entries = rows.filter(row => row.permission === scope)
      if (entries.length !== 1 || entries[0]?.status !== "granted") throw new MetaGraphError("permissions")
    }
    const personal = await list(token, signal)
    const owned = await list(token, signal, true)
    if (!owned.length) throw new MetaGraphError("empty")
    // Business ownership alone is not proof of access. verifyPage also
    // requires a newly issued Page credential and its independent identity.
    if (!personal.length) {
      console.info("UNDA_META_TRIAL discovered via business")
      return owned
    }
    const names = new Map(owned.map(p => [p.id,p.name]))
    const common = personal.filter(p => names.get(p.id) === p.name)
    if (!common.length) throw new MetaGraphError("mismatch")
    console.info("UNDA_META_TRIAL discovered via both lists")
    return common
  }

  // Only for an already verified active native ID, supplied by the private server configuration.
  // A public Page name is not evidence of access. Require both grants and a Page credential
  // whose own identity matches that ID. Never use this for a nonempty list of different Pages.
  async function pinned(token: string, id: string, signal: AbortSignal): Promise<MetaPage> {
    if (!numericId(id)) throw new MetaGraphError("input")
    const perms = await get("me/permissions", "permission,status", token, signal)
    if (!Array.isArray(perms.data)) throw new MetaGraphError("response")
    const allowed = new Set(perms.data.map(object).filter(p => p.status === "granted").map(p => p.permission))
    if (!allowed.has("pages_show_list") || !allowed.has("pages_read_engagement")) {
      console.warn("UNDA_META_TRIAL permissions missing")
      throw new MetaGraphError("mismatch")
    }
    const grant = await get(id, "id,name,access_token", token, signal)
    if (grant.id !== id || !opaque(grant.access_token) || grant.access_token === token) {
      console.warn("UNDA_META_TRIAL page credential missing")
      throw new MetaGraphError("mismatch")
    }
    const identity = await get("me", "id,name", grant.access_token, signal)
    const name = pageName(identity.name)
    if (identity.id !== id || grant.name !== name) throw new MetaGraphError("mismatch")
    return {id,name,tasks:[]}
  }

  return {
    loginUrl(state: string) {
      if (typeof state !== "string" || !/^[\w-]{43}$/.test(state)) throw new MetaGraphError("input")
      const url = new URL("https://www.facebook.com/" + version + "/dialog/oauth")
      url.search = new URLSearchParams({
        client_id: appId, config_id: configId, redirect_uri: redirectUri, response_type: "code", state,
      }).toString()
      return url.href
    },
    async exchange(code: string): Promise<string> {
      if (!opaque(code)) throw new MetaGraphError("input")
      const result = await request(new URL(graph + "oauth/access_token"), {
        method: "POST", signal: AbortSignal.timeout(10_000),
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code", client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code,
        }),
      })
      if (!opaque(result.access_token) || (result.token_type !== undefined &&
        (typeof result.token_type !== "string" || result.token_type.toLowerCase() !== "bearer"))) {
        throw new MetaGraphError("response")
      }
      return result.access_token
    },
    pages(userToken: string): Promise<MetaPage[]> {
      return list(userToken, AbortSignal.timeout(12_000))
    },
    async trialPage(userToken: string, pageId: string): Promise<MetaPage | null> {
      if (!numericId(pageId)) throw new MetaGraphError("input")
      const signal = AbortSignal.timeout(15_000)
      if (businessId) return (await discover(userToken,signal)).find(p => p.id === pageId) ?? null
      const pages = await list(userToken, signal)
      if (pages.length) return pages.find(p => p.id === pageId) ?? null
      console.info("UNDA_META_TRIAL selection empty")
      return pinned(userToken, pageId, signal)
    },
    async verifyPage(userToken: string, pageId: string, checkPinned = false): Promise<MetaPage> {
      if (!numericId(pageId)) throw new MetaGraphError("input")
      const signal = AbortSignal.timeout(15_000)
      const pages = businessId ? await discover(userToken,signal) : await list(userToken, signal)
      if (!businessId && checkPinned && !pages.length) return pinned(userToken, pageId, signal)
      const page = pages.find(p => p.id === pageId)
      if (!page) throw new MetaGraphError("mismatch")
      // Ask for the selected Page's token only, then verify who that token actually represents.
      const grant = await get(page.id, "id,access_token", userToken, signal)
      if (grant.id !== page.id || !opaque(grant.access_token) || grant.access_token === userToken) {
        throw new MetaGraphError("mismatch")
      }
      const identity = await get("me", "id,name", grant.access_token, signal)
      if (identity.id !== page.id || pageName(identity.name) !== page.name) throw new MetaGraphError("mismatch")
      return page
    },
  }
}
