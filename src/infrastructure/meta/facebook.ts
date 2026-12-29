import { createHmac } from "node:crypto"
import { createMetaClient, type MetaConfig } from "./graph"

export type FacebookPage = { id: string; name: string; businessId: string; businessName: string }
export type FacebookScope = { businessId: string; pageId: string; review: boolean; choosing?: true }
export type FacebookResult = {
  permalink: string | null
  reactions: number | null
  comments: number | null
  shares: number | null
  views: number | null
  /** Unique post viewers, not unique people across all posts. */
  reach: number | null
}
export type FacebookPhoto = { bytes: Uint8Array; mime: string }
export type FacebookCard = { title: string; link: string; picture: string }
export type FacebookPublishOptions = { cards?: FacebookCard[]; scheduledAt?: string; story?: boolean }
type Failure = "configuration" | "input" | "mismatch" | "empty" | "expired" | "permissions" | "unavailable" | "denied" | "unknown"

/** Safe to classify in the caller. Do not attach upstream messages, tokens or the response URL. */
export class FacebookError extends Error {
  constructor(readonly kind: Failure) {
    super("Facebook: " + kind)
    this.name = "FacebookError"
  }
}

type Row = Record<string, unknown>
type Query = Record<string, string>
const fail = (kind: Failure): never => { throw new FacebookError(kind) }
const numeric = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,31}$/.test(value)
const opaque = (value: unknown): value is string => typeof value === "string" && /^[!-~]{1,8192}$/.test(value)
const record = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value)
const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
const validName = (value: unknown): value is string => typeof value === "string" && !!value.trim() && value.length <= 300 && !/[\r\n\t]/.test(value)
const validPage = (p: FacebookPage) => numeric(p.id) && numeric(p.businessId) && validName(p.businessName) && validName(p.name)
const belongs = (id: unknown, page: FacebookPage): id is string =>
  typeof id === "string" && /^[1-9]\d{0,31}_[1-9]\d{0,31}$/.test(id) && id.startsWith(page.id + "_")

// The Stories API may encode an ID as an unquoted 64-bit integer. Preserve its
// original digits. Never turn a rounded JS number into a different receipt.
function storyIds(key: string, value: unknown, context?: { source?: string }) {
  if ((key !== "id" && key !== "post_id") || typeof value !== "number") return value
  if (context?.source !== undefined) return numeric(context.source) ? context.source : null
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null
}

async function bounded(response: Response, story = false): Promise<Row> {
  const reader = response.body?.getReader()
  if (!reader) return fail("unavailable")
  const cap = 256 * 1024
  try {
    if (Number(response.headers.get("content-length")) > cap) return fail("unavailable")
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.byteLength) > cap) return fail("unavailable")
      chunks.push(value)
    }
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"), story ? storyIds : undefined)
    return record(parsed) ? parsed : fail("unavailable")
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

// The transport is never retried. Only an explicit Graph rejection can establish
// a failed write. A timeout, partial reply or malformed receipt must be reconciled.
async function send(transport: typeof fetch, url: URL, init: RequestInit, mode: "read" | "write" | "story-read" | "story-write" = "read"): Promise<Row> {
  const write = mode === "write" || mode === "story-write"
  let response: Response, data: Row
  try {
    response = await transport(url, { ...init, cache: "no-store", credentials: "omit", redirect: "error" })
    if (response.redirected) {
      void response.body?.cancel().catch(() => undefined)
      return fail(write ? "unknown" : "unavailable")
    }
    data = await bounded(response, mode === "story-write" || mode === "story-read")
  } catch {
    return fail(write ? "unknown" : "unavailable")
  }
  if (response.status === 200 && !("error" in data)) return data
  const err = record(data.error) ? data.error : {}
  const rejected = [400, 401, 403].includes(response.status) && typeof err.code === "number" &&
    Number.isSafeInteger(err.code) && err.code > 0 && err.is_transient !== true && !("id" in data || "post_id" in data)
  if (write) return fail(rejected ? "denied" : "unknown")
  if (rejected && (err.code === 190 || err.code === 102)) return fail("expired")
  if (rejected && (err.code === 10 || err.code === 200 || response.status === 403)) return fail("permissions")
  return fail("unavailable")
}

function parseList(data: unknown): Row[] {
  if (!Array.isArray(data) || data.length > 100 || !data.every(record)) return fail("unavailable")
  return data
}

function assets(rows: Row[]) {
  const result = new Map<string, string>()
  for (const { id, name } of rows) {
    if (!numeric(id) || !validName(name) || result.has(id)) return fail("mismatch")
    result.set(id, name)
  }
  return result
}

function photoForm(photo: FacebookPhoto, message?: string) {
  // Callers must decode, orient and re-encode the exact preview before approval.
  const { bytes, mime } = photo
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > 4_000_000) return fail("input")
  const png = mime === "image/png" && [137,80,78,71,13,10,26,10].every((x, i) => bytes[i] === x)
  const jpeg = mime === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (!jpeg && !png) return fail("input")
  const form = new FormData()
  if (message !== undefined) form.set("caption", message)
  form.set("source", new Blob([new Uint8Array(bytes)], { type: mime }), png ? "post.png" : "post.jpg")
  return form
}

// Restrict the beta to UNDA destinations. Check the original authority as well:
// URL normalization can silently drop explicit port 443 and empty credentials.
export function undaLink(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2048 && !/[\s\\\p{Cc}]/u.test(value) &&
    /^https:\/\/(?:www\.)?unda\.pro(?:[/?#]|$)/.test(value) && URL.canParse(value)
}

function carousel(body: URLSearchParams, cards: FacebookCard[]) {
  if (!Array.isArray(cards) || cards.length < 2 || cards.length > 5) return fail("input")
  const pictures = new Set<string>()
  const attachments = []
  for (const card of cards) {
    if (!record(card)) return fail("input")
    const { title, link, picture } = card
    if (!validName(title) || [...title].length > 70 || /\p{Cc}/u.test(title) || title !== Buffer.from(title).toString("utf8") ||
        !undaLink(link) || typeof picture !== "string" || pictures.has(picture) ||
        !(/^https:\/\/app\.unda\.pro\/api\/meta\/media\/[A-Za-z0-9_-]{43}$/.test(picture) ||
          (undaLink(picture) && /^https:\/\/unda\.pro\/[^?#]+\.(?:png|jpe?g|webp)$/i.test(picture)))) return fail("input")
    pictures.add(picture)
    attachments.push({ link, name: title, picture })
  }
  body.set("link", attachments[0]!.link)
  body.set("child_attachments", JSON.stringify(attachments))
  body.set("multi_share_end_card", "false")
  body.set("multi_share_optimized", "false")
}

export function scheduleSeconds(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return fail("input")
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== (value.length === 20 ? value.slice(0, -1) + ".000Z" : value))
    return fail("input")
  const seconds = Math.floor(ms / 1000)
  const delay = seconds - Math.floor(Date.now() / 1000)
  if (delay < 600 || delay > 30 * 86400) return fail("input")
  return seconds
}

function permalink(value: unknown, id: string) {
  if (typeof value !== "string" || value.length > 4096) return null
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || !["facebook.com", "www.facebook.com", "m.facebook.com"].includes(url.hostname) ||
        url.port || url.username || url.password || url.pathname === "/") return null
    // Do not return provider tracking parameters or redirect links to the browser.
    const [page, post] = id.split("_")
    return "https://www.facebook.com/" + page + "/posts/" + post
  } catch { return null }
}

// Meta supplies the actual Story URL. A post_id cannot be used to build one.
export function storyPermalink(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096 ||
      !/^https:\/\/(?:www\.|m\.)?facebook\.com\/stories\/[1-9]\d{0,31}\/(?:[A-Za-z0-9_+=-]|%3[Dd]|%2[BbFf])+\/?(?:[?#][^\s]*)?$/.test(value))
    return null
  const url = new URL(value)
  url.hash = ""
  url.search = url.searchParams.get("view_single") === "1" ? "view_single=1" : ""
  return url.href
}

function storyReceipt(page: FacebookPage, value: unknown) {
  if (belongs(value, page)) return value
  return numeric(value) ? page.id + "_" + value : null
}

function summary(value: unknown) {
  return record(value) && record(value.summary) ? count(value.summary.total_count) : null
}

/** A fixed Facebook Login for Business configuration. No background posting. */
export function createFacebook(config: MetaConfig, transport: typeof fetch = fetch) {
  const { version, appSecret, appId, businessId, redirectUri } = config
  if (version !== "v27.0") return fail("configuration")
  const login = (() => {
    try { return createMetaClient(config, transport) } catch { return fail("configuration") }
  })()
  const graph = "https://graph.facebook.com/" + version + "/"
  function loginUrl(state: string): string {
    try { return login.loginUrl(state) } catch { return fail("input") }
  }
  async function exchange(code: string): Promise<string> {
    if (!opaque(code)) return fail("input")
    const signal = AbortSignal.timeout(16_000)
    async function grant(fields: Query) {
      const result = await send(transport, new URL(graph + "oauth/access_token"), {
        method: "POST", signal, body: new URLSearchParams({ client_id: appId, client_secret: appSecret, ...fields }),
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      })
      if (!opaque(result.access_token) || (result.token_type !== undefined &&
        (typeof result.token_type !== "string" || result.token_type.toLowerCase() !== "bearer"))) return fail("unavailable")
      return { token: result.access_token, lifetime: count(result.expires_in) }
    }
    const first = await grant({ grant_type: "authorization_code", redirect_uri: redirectUri, code })
    if (first.lifetime !== null && first.lifetime > 86400) return first.token
    const longer = await grant({ grant_type: "fb_exchange_token", fb_exchange_token: first.token })
    if (longer.lifetime !== null && longer.lifetime <= 86400) return fail("expired")
    return longer.token
  }

  function endpoint(path: string, token: string, query: Query) {
    if (!opaque(token)) return fail("input")
    const url = new URL(graph + path)
    url.search = new URLSearchParams({ ...query, appsecret_proof: createHmac("sha256", appSecret).update(token).digest("hex") }).toString()
    return url
  }
  function headers(token: string) { return { Accept: "application/json", Authorization: "Bearer " + token } }
  function read(path: string, token: string, query: Query, signal: AbortSignal) {
    return send(transport, endpoint(path, token, query), { method: "GET", signal, headers: headers(token) })
  }
  async function list(path: string, fields: string, token: string, signal: AbortSignal) {
    const query: Query = { fields, limit: "100" }
    const seen = new Set<string>()
    const result: Row[] = []
    for (let i = 0; i < 10; i++) {
      const page = await read(path, token, query, signal)
      result.push(...parseList(page.data))
      if (page.paging == null) return result
      if (!record(page.paging)) return fail("unavailable")
      if (page.paging.next == null) return result
      // Never follow paging.next. It can carry credentials or point elsewhere.
      const cursor = record(page.paging.cursors) && page.paging.cursors.after
      if (!opaque(cursor) || cursor.length > 2048 || seen.has(cursor)) return fail("unavailable")
      seen.add(cursor)
      query.after = cursor
    }
    return fail("unavailable")
  }

  async function discoverWithPermissions(token: string, scope: FacebookScope, signal = AbortSignal.timeout(18_000)) {
    if (scope.choosing === true) {
      // Empty scope is valid solely for a new member's Page chooser.
      if (scope.review !== false || businessId !== undefined || scope.pageId !== "" || scope.businessId !== "")
        return fail("configuration")
    } else if (!numeric(scope.businessId) || !numeric(scope.pageId) || typeof scope.review !== "boolean" ||
      (businessId && scope.businessId !== businessId)) return fail("configuration")
    const grants = await list("me/permissions", "permission,status", token, signal)
    function granted(permission: string) {
      const found = grants.filter(g => g.permission === permission)
      return found.length === 1 && found[0]?.status === "granted"
    }
    if (!["business_management", "pages_show_list", "pages_read_engagement", "pages_manage_posts"].every(granted))
      return fail("permissions")
    const allowed = (id: string, pinned: string) => scope.choosing === true || (scope.review ? id !== pinned : id === pinned)
    const portfolios = [...assets(await list("me/businesses", "id,name", token, signal))]
      .filter(([id]) => allowed(id, scope.businessId))
    if (!portfolios.length) return fail("empty")
    if (portfolios.length > 20) return fail("mismatch")
    const personal = await list("me/accounts", "id,name,tasks", token, signal)
    // Some business-scoped logins return no personal Pages. In that case only,
    // check this user's assignments. Portfolio ownership or permitted_tasks
    // alone do not imply that the signed-in person can create content.
    const memberships = personal.length ? [] : await list("me/business_users", "id,business{id}", token, signal)
    const pages: FacebookPage[] = []
    const found = new Set<string>()
    let missingTask = false
    for (const [portfolio, businessName] of portfolios) {
      let assigned = personal
      if (!personal.length) {
        const membership = memberships.filter(m => record(m.business) && m.business.id === portfolio)
        if (!membership.length) continue
        const userId = membership[0]?.id
        if (membership.length !== 1 || !numeric(userId)) return fail("mismatch")
        assigned = await list(userId + "/assigned_pages", "id,name,tasks", token, signal)
      }
      const names = assets(assigned)
      const eligible = new Set(assigned.filter(p => Array.isArray(p.tasks) && p.tasks.includes("CREATE_CONTENT")).map(p => p.id))
      if (!eligible.size) {
        if (assigned.length) missingTask = true
        continue
      }
      const owned = assets(await list(portfolio + "/owned_pages", "id,name", token, signal))
      for (const [id, name] of owned) {
        if (!allowed(id, scope.pageId) || !eligible.has(id)) continue
        if (found.has(id) || names.get(id) !== name) return fail("mismatch")
        found.add(id)
        pages.push({ id, name, businessId: portfolio, businessName })
      }
    }
    if (!pages.length) return fail(missingTask ? "permissions" : "empty")
    return { pages, readInsights: granted("read_insights") }
  }

  async function discover(token: string, scope: FacebookScope) {
    return (await discoverWithPermissions(token, scope)).pages
  }
  async function identity(token: string, page: FacebookPage, signal = AbortSignal.timeout(7_000)) {
    if (!validPage(page)) return fail("input")
    const who = await read("me", token, { fields: "id,name" }, signal)
    if (who.id !== page.id || who.name !== page.name) return fail("mismatch")
  }
  // One bounded sample for a connected Page. Request only counters and dates.
  // User content, authored text, identifiers and paging links never leave here.
  async function pageResearch(token: string, page: FacebookPage) {
    if (!validPage(page) || page.businessId !== businessId) return fail("input")
    const signal = AbortSignal.timeout(8_000)
    const who = await read("me", token, { fields: "id,name,followers_count" }, signal)
    if (who.id !== page.id || who.name !== page.name) return fail("mismatch")
    const currentFollowers = count(who.followers_count)
    const observed = new Date().toISOString()
    const publishedSample: { publishedAt: string; reactions: number | null; comments: number | null }[] = []
    try {
      const posts = await read(page.id + "/published_posts", token, {
        limit: "12", fields: "id,created_time,reactions.limit(0).summary(true),comments.limit(0).summary(true)",
      }, signal)
      const seen = new Set<string>()
      for (const post of parseList(posts.data).slice(0,12)) {
        if (!belongs(post.id,page) || seen.has(post.id) || typeof post.created_time!=="string") continue
        seen.add(post.id)
        const time = Date.parse(post.created_time)
        const reactions = summary(post.reactions), comments = summary(post.comments)
        if (Number.isFinite(time) && time <= Date.now() && (reactions!==null || comments!==null))
          publishedSample.push({ publishedAt:new Date(time).toISOString(), reactions, comments })
      }
    } catch { /* Optional counters may be denied independently of Page access. */ }
    return currentFollowers===null && !publishedSample.length ? null :
      { source:"Facebook Page", observed, currentFollowers, publishedSample }
  }
  async function verifyLinks(token: string, page: FacebookPage, links: string[]): Promise<boolean> {
    if (!record(page) || !Array.isArray(links) || links.length < 2 || links.length > 5) return fail("input")
    const unique = new Set(links)
    for (const link of unique) {
      if (!undaLink(link) || link !== Buffer.from(link).toString("utf8")) return fail("input")
    }
    const signal = AbortSignal.timeout(15_000)
    await identity(token, page, signal)
    // A single URL node per request keeps commas, queries and fragments intact.
    // Page feed custom attachments need an explicit grant for each destination.
    for (const id of unique) {
      const node = await read("", token, { id, fields: "ownership_permissions{can_customize_link_posts}" }, signal)
      if (node.id !== id || !record(node.ownership_permissions) ||
          node.ownership_permissions.can_customize_link_posts !== true) return false
    }
    return true
  }
  async function connect(token: string, page: FacebookPage, scope: FacebookScope) {
    if (!validPage(page)) return fail("input")
    const signal = AbortSignal.timeout(24_000)
    const { pages, readInsights } = await discoverWithPermissions(token, scope, signal)
    const match = pages.find(p => p.id === page.id && p.name === page.name &&
      p.businessId === page.businessId && p.businessName === page.businessName)
    if (!match) return fail("mismatch")
    const grant = await read(match.id, token, { fields: "id,access_token" }, signal)
    if (grant.id !== match.id || !opaque(grant.access_token) || grant.access_token === token) return fail("mismatch")
    await identity(grant.access_token, match, signal)
    return { page: match, token: grant.access_token, readInsights }
  }

  async function publishStory(token: string, page: FacebookPage, photo: FacebookPhoto) {
    // Always upload fresh bytes as an unpublished photo. The second and only
    // public write is scoped to the same verified Page. No feed fallback.
    const body = photoForm(photo)
    body.set("published", "false")
    await identity(token, page)
    const signal = AbortSignal.timeout(35_000)
    const write = (edge: "photos" | "photo_stories", data: FormData | URLSearchParams) =>
      send(transport, endpoint(page.id + "/" + edge, token, {}),
        { method: "POST", headers: headers(token), signal, body: data }, "story-write")
    const media = await write("photos", body)
    if (!numeric(media.id) || media.post_id != null || media.published === true) return fail("unknown")
    const receipt = await write("photo_stories", new URLSearchParams({ photo_id: media.id }))
    if (receipt.success !== true) return fail("unknown")
    return storyReceipt(page, receipt.post_id) ?? fail("unknown")
  }

  async function publish(token: string, page: FacebookPage, message: string, photo?: FacebookPhoto,
    options: FacebookPublishOptions = {}): Promise<string> {
    if (!validPage(page) || !record(options) ||
        Object.keys(options).some(k => k !== "scheduledAt" && k !== "cards" && k !== "story")) return fail("input")
    if (options.story === true) {
      if (!photo || message !== "" || options.cards !== undefined || options.scheduledAt !== undefined) return fail("input")
      return publishStory(token, page, photo)
    }
    if ((options.story !== undefined && options.story !== false) || typeof message !== "string" ||
        !message.trim() || message.length > 63_206 ||
        message.includes("\0") || message !== Buffer.from(message).toString("utf8")) return fail("input")
    const { cards, scheduledAt } = options
    const body = photo ? photoForm(photo, message) : new URLSearchParams({ message })
    if (cards !== undefined) {
      if (!(body instanceof URLSearchParams)) return fail("input")
      carousel(body, cards)
    }
    if (scheduledAt !== undefined) {
      body.set("published", "false")
      body.set("scheduled_publish_time", String(scheduleSeconds(scheduledAt)))
      if (photo) body.set("unpublished_content_type", "SCHEDULED")
    } else body.set("published", "true")
    const url = endpoint(page.id + (photo ? "/photos" : "/feed"), token, {})
    await identity(token, page)
    // A slow identity lookup can push the requested time outside the allowed window.
    if (scheduledAt !== undefined) scheduleSeconds(scheduledAt)
    const receipt = await send(transport, url, { method: "POST", headers: headers(token), body, signal: AbortSignal.timeout(22_000) }, "write")
    // A photo node ID alone is not a feed post receipt.
    const id = photo ? receipt.post_id : receipt.id
    if (belongs(id, page)) return id
    if (photo && numeric(id)) {
      const candidate = page.id + "_" + id
      // Verify a short photo post_id by reading the Page-bound post. This is
      // after the write, so even a failed read means delivery is unknown.
      const post = await read(candidate, token, { fields: "id" }, AbortSignal.timeout(7_000)).catch(() => fail("unknown"))
      if (post.id === candidate) return candidate
    }
    return fail("unknown")
  }

  async function scheduledStatus(token: string, page: FacebookPage, postId: string) {
    if (!validPage(page) || !belongs(postId, page)) return fail("input")
    const signal = AbortSignal.timeout(15_000)
    await identity(token, page, signal)
    const post = await read(postId, token, { fields: "id,is_published,scheduled_publish_time" }, signal)
    if (post.id !== postId) return fail("mismatch")
    if (typeof post.is_published !== "boolean") return fail("unavailable")
    const value = post.scheduled_publish_time
    const seconds = typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : value
    if (seconds != null && (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 0 || seconds > 9999999999))
      return fail("unavailable")
    return { published: post.is_published, scheduledAt: seconds ? new Date(seconds * 1000).toISOString() : null }
  }

  async function results(token: string, page: FacebookPage, postId: string, readInsights = true, story = false): Promise<FacebookResult> {
    if (!validPage(page) || !belongs(postId, page)) return fail("input")
    const signal = AbortSignal.timeout(15_000)
    await identity(token, page, signal)
    async function optional<T>(lookup: () => Promise<T>) {
      try { return await lookup() } catch (e) {
        if (e instanceof FacebookError && (e.kind === "expired" || e.kind === "mismatch")) throw e
        return null
      }
    }
    async function engagement(field: string) {
      const data = await read(postId, token, { fields: "id," + field }, signal)
      if (data.id !== postId) return fail("mismatch")
      return data
    }
    async function metric(name: string) {
      const payload = await read(postId + "/insights", token, { metric: name, period: "lifetime" }, signal)
      const rows = parseList(payload.data).filter(row => row.name === name && row.period === "lifetime")
      if (rows.length !== 1) return null
      const row = rows[0]!
      if (row.id != null && row.id !== postId + "/insights/" + name + "/lifetime") return null
      if (!Array.isArray(row.values) || row.values.length !== 1 || !record(row.values[0])) return null
      return count(row.values[0].value)
    }
    if (story) {
      const stories = await send(transport, endpoint(page.id + "/stories", token, { limit: "100" }),
        { method: "GET", headers: headers(token), signal }, "story-read")
      const found = parseList(stories.data).filter(row => storyReceipt(page, row.post_id) === postId)
      const match = found[0]
      if (found.length !== 1 || !match || typeof match.status !== "string" ||
          !["published", "archived"].includes(match.status.toLowerCase())) return fail("unavailable")
      const url = match.status.toLowerCase() === "published" ? storyPermalink(match.url) : null
      // A numeric Story receipt is distinct from the corresponding feed
      // post. Graph v27 rejects the post-insights edge for this object.
      if (numeric(match.post_id))
        return { permalink: url, views: null, reach: null, reactions: null, comments: null, shares: null }
      // Only attempt post insights if Graph itself supplied a composite post ID.
      const [views, reach] = await Promise.all([
        readInsights ? optional(() => metric("post_media_view")) : null,
        readInsights ? optional(() => metric("post_total_media_view_unique")) : null,
      ])
      return { permalink: url, views, reach, reactions: null, comments: null, shares: null }
    }
    const post = await read(postId, token, { fields: "id,permalink_url,is_published" }, signal)
    if (post.id !== postId || post.is_published !== true) return fail("mismatch")
    const [reactions, comments, shares, views, reach] = await Promise.all([
      optional(async () => summary((await engagement("reactions.limit(0).summary(true)")).reactions)),
      optional(async () => summary((await engagement("comments.limit(0).summary(true)")).comments)),
      optional(async () => {
        const shares = (await engagement("shares")).shares
        return record(shares) ? count(shares.count) : null
      }),
      readInsights ? optional(() => metric("post_media_view")) : null,
      readInsights ? optional(() => metric("post_total_media_view_unique")) : null,
    ])
    return { permalink: permalink(post.permalink_url, postId), reactions, comments, shares, views, reach }
  }

  return { loginUrl, exchange, discover, discoverWithPermissions, connect, identity, pageResearch, verifyLinks, publish, scheduledStatus, results }
}
