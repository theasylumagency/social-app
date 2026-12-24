import { createHmac } from "node:crypto"
import { createMetaClient, MetaGraphError, type MetaConfig } from "./graph"

type Item = { id: string; name: string }
export type ReviewChoice = { business: Item; page: Item }

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MetaGraphError("response")
  return value as Record<string, unknown>
}
function item(row: Record<string, unknown>): Item {
  const { id, name } = row
  if (typeof id !== "string" || !/^[1-9]\d{0,31}$/.test(id) || typeof name !== "string" ||
      !name.trim() || name.length > 300 || /[\r\n\t]/.test(name)) throw new MetaGraphError("response")
  return { id, name }
}
function same(a: Item, b: Item) { return a.id === b.id && a.name === b.name }
function rows(result: Record<string, unknown>) {
  if (!Array.isArray(result.data) || result.data.length > 100) throw new MetaGraphError("response")
  // A partial list cannot establish that exactly one current asset was selected.
  if (result.paging != null && record(result.paging).next != null) throw new MetaGraphError("limit")
  return result.data.map(record)
}
function only(result: Record<string, unknown>, excluded: string) {
  const list = rows(result)
  if (!list.length) throw new MetaGraphError("empty")
  if (list.length !== 1) throw new MetaGraphError("limit")
  const entry = item(list[0]!)
  if (entry.id === excluded) throw new MetaGraphError("mismatch")
  return entry
}

/** Business and Page IDs come from the reviewer's grant only. The owner pilot
 * IDs are exclusions and must never be used as lookup targets here. */
export function reviewGraph(config: MetaConfig, excludedPage: string, transport: typeof fetch = fetch) {
  const excludedBusiness = config.businessId
  if (!excludedBusiness || !/^[1-9]\d{0,31}$/.test(excludedPage)) throw new MetaGraphError("configuration")
  const { loginUrl, exchange } = createMetaClient(config, transport)

  async function read(path: string, fields: string, token: string, signal: AbortSignal, limit?: number) {
    if (!/^[!-~]{1,8192}$/.test(token)) throw new MetaGraphError("input")
    const url = new URL("https://graph.facebook.com/" + config.version + "/" + path)
    url.searchParams.set("fields", fields)
    if (limit) url.searchParams.set("limit", String(limit))
    url.searchParams.set("appsecret_proof", createHmac("sha256", config.appSecret).update(token).digest("hex"))
    const response = await transport(url, {
      method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
    })
    if (response.redirected || response.status !== 200 || !response.body) {
      await response.body?.cancel()
      throw new MetaGraphError("denied")
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > 65536) throw new MetaGraphError("limit")
        chunks.push(value)
      }
      const result = record(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      if ("error" in result) throw new MetaGraphError("denied")
      return result
    } finally {
      void reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  }
  async function discover(token: string, signal = AbortSignal.timeout(14_000)): Promise<ReviewChoice> {
    const grants = rows(await read("me/permissions", "permission,status", token, signal, 100))
    for (const permission of ["business_management", "pages_show_list", "pages_read_engagement"]) {
      const found = grants.filter(g => g.permission === permission)
      if (found.length !== 1 || found[0]?.status !== "granted") throw new MetaGraphError("permissions")
    }
    const business = only(await read("me/businesses", "id,name", token, signal, 2), excludedBusiness!)
    const page = only(await read("me/accounts", "id,name", token, signal, 2), excludedPage)
    const owned = only(await read(business.id + "/owned_pages", "id,name", token, signal, 2), excludedPage)
    if (!same(page, owned)) throw new MetaGraphError("mismatch")
    return { business, page }
  }
  async function verify(token: string, shown: ReviewChoice) {
    const signal = AbortSignal.timeout(18_000)
    const { business, page } = await discover(token, signal)
    if (!same(business, shown.business) || !same(page, shown.page)) throw new MetaGraphError("mismatch")
    const grant = await read(page.id, "id,access_token", token, signal)
    if (grant.id !== page.id || typeof grant.access_token !== "string" || grant.access_token === token)
      throw new MetaGraphError("mismatch")
    const identity = item(await read("me", "id,name", grant.access_token, signal))
    if (!same(identity, page)) throw new MetaGraphError("mismatch")
  }
  return { loginUrl, exchange, discover, verify }
}
