import { createHmac } from "node:crypto"

type VerifiedType = "BUSINESS" | "MEDIA_CREATOR"
export type InstagramAccount = { pageId: string; id: string; username: string; accountType: VerifiedType | "UNKNOWN" }
export type InstagramInput =
  | { kind: "image"; url: string; caption: string; aiGenerated?: boolean }
  | { kind: "reel"; url: string; caption: string; shareToFeed?: boolean; aiGenerated?: boolean }
  | { kind: "story"; url: string; video?: boolean; aiGenerated?: boolean }
  | { kind: "child"; url: string; video?: boolean }
  | { kind: "carousel"; children: string[]; caption: string; aiGenerated?: boolean }
export type InstagramStatus = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED"
export type InstagramResult = {
  permalink: string | null
  likes: number | null
  comments: number | null
  shares: number | null
  reach: number | null
  views: number | null
  saved: number | null
}

type Failure = "configuration" | "input" | "mismatch" | "empty" | "expired" | "permissions" | "unavailable" | "denied" | "unknown"
export class InstagramError extends Error {
  constructor(readonly kind: Failure) {
    super("Instagram: " + kind)
    this.name = "InstagramError"
  }
}

type Row = Record<string, unknown>
type Params = Record<string, string>
const fail = (kind: Failure): never => { throw new InstagramError(kind) }
const record = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x)
const numeric = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,31}$/.test(x)
const opaque = (x: unknown): x is string => typeof x === "string" && /^[!-~]{1,8192}$/.test(x)
const username = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_.]{1,30}$/.test(x)
const handle = (x: string) => typeof x === "string" ? x.replace(/^@/, "") : ""
const deadline = () => AbortSignal.timeout(16_000)
const required = [
  "pages_show_list", "pages_read_engagement", "business_management",
  "instagram_basic", "instagram_content_publish", "instagram_manage_insights",
] as const

async function bounded(response: Response): Promise<Row> {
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
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    return record(parsed) ? parsed : fail("unavailable")
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function mediaForm(media: InstagramInput, accountType: InstagramAccount["accountType"]): Params {
  if (!record(media)) return fail("input")
  const params: Params = {}
  const allowed = (keys: string[]) => {
    if (Object.keys(media).some(k => k !== "kind" && !keys.includes(k))) return fail("input")
  }
  if (media.kind !== "child") {
    if (media.aiGenerated !== undefined && typeof media.aiGenerated !== "boolean") return fail("input")
    if (media.aiGenerated) params.is_ai_generated = "true"
  }
  if (media.kind !== "story" && media.kind !== "child") {
    const caption = media.caption
    if (typeof caption !== "string" || caption.length > 4400 || [...caption].length > 2200 ||
        /\p{Cc}/u.test(caption.replace(/[\t\n\r]/g, "")) || caption !== Buffer.from(caption).toString("utf8") ||
        (caption.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0) > 30 || (caption.match(/@[A-Za-z0-9._]+/g)?.length ?? 0) > 20) return fail("input")
    if (caption) params.caption = caption
  }
  if (media.kind === "carousel") {
    allowed(["children", "caption", "aiGenerated"])
    const ids = media.children
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 20 || ![...ids].every(numeric) || new Set(ids).size !== ids.length) return fail("input")
    return { ...params, media_type: "CAROUSEL", children: ids.join(",") }
  }
  if (typeof media.url !== "string" || !/^https:\/\/app\.unda\.pro\/api\/meta\/media\/[A-Za-z0-9_-]{43}$/.test(media.url)) return fail("input")
  switch (media.kind) {
    case "image":
      allowed(["url", "caption", "aiGenerated"])
      return { ...params, image_url: media.url }
    case "reel":
      allowed(["url", "caption", "shareToFeed", "aiGenerated"])
      if (media.shareToFeed !== undefined && typeof media.shareToFeed !== "boolean") return fail("input")
      return { ...params, media_type: "REELS", video_url: media.url, share_to_feed: String(media.shareToFeed === true) }
    case "story":
    case "child":
      if (media.video !== undefined && typeof media.video !== "boolean") return fail("input")
      if (media.kind === "story") {
        allowed(["url", "video", "aiGenerated"])
        if (accountType !== "BUSINESS") return fail("permissions")
        params.media_type = "STORIES"
      } else {
        allowed(["url", "video"])
        params.is_carousel_item = "true"
        if (media.video) params.media_type = "VIDEO"
      }
      params[media.video ? "video_url" : "image_url"] = media.url
      return params
    default:
      return fail("input")
  }
}

function permalink(url: unknown, user: string) {
  if (typeof url !== "string") return null
  if (/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[A-Za-z0-9_-]{1,100}\/?$/.test(url)) return url
  const story = /^https:\/\/(?:www\.)?instagram\.com\/stories\/([A-Za-z0-9_.]{1,30})\/\d{1,32}\/?$/.exec(url)
  return story?.[1]?.toLowerCase() === user.toLowerCase() ? url : null
}

function metric(data: Row[], name: string) {
  const rows = data.filter(row => row.name === name)
  const row = rows[0]
  if (!row || rows.length !== 1 || (row.period !== undefined && row.period !== "lifetime") ||
      !Array.isArray(row.values) || row.values.length !== 1 || !record(row.values[0])) return null
  const value = row.values[0].value
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

// Facebook Login for Business. No arbitrary Graph paths, redirects, retries or
// paging URLs. A Page token stays server-side, outside all query strings.
function instagramClient(version: string, transport: typeof fetch = fetch, appSecret?: string) {
  if (version !== "v27.0" || (appSecret !== undefined && !opaque(appSecret))) return fail("configuration")
  async function send(token: string, path: string, query: Params, signal: AbortSignal, form?: Params): Promise<Row> {
    if (!opaque(token)) return fail("input")
    const url = new URL("https://graph.facebook.com/" + version + "/" + path)
    url.search = new URLSearchParams(query).toString()
    if (appSecret) url.searchParams.set("appsecret_proof", createHmac("sha256", appSecret).update(token).digest("hex"))
    let response: Response, data: Row
    try {
      response = await transport(url, {
        method: form ? "POST" : "GET", cache: "no-store", credentials: "omit", redirect: "error", signal,
        headers: { Accept: "application/json", Authorization: "Bearer " + token },
        ...(form ? { body: new URLSearchParams(form) } : {}),
      })
      if (response.redirected) {
        void response.body?.cancel().catch(() => undefined)
        return fail(form ? "unknown" : "unavailable")
      }
      data = await bounded(response)
    } catch {
      return fail(form ? "unknown" : "unavailable")
    }
    if (response.status === 200 && !("error" in data) && data.success !== false) return data
    const err = record(data.error) ? data.error : {}
    const rejected = [400, 401, 403].includes(response.status) && typeof err.code === "number" &&
      Number.isSafeInteger(err.code) && err.code > 0 && (err.is_transient === undefined || err.is_transient === false) &&
      !("id" in data || "media_id" in data || "creation_id" in data || data.success === true)
    if (form) return fail(rejected ? "denied" : "unknown")
    if (rejected && (err.code === 190 || err.code === 102)) return fail("expired")
    if (rejected && (err.code === 10 || err.code === 200 || response.status === 403)) return fail("permissions")
    return fail("unavailable")
  }

  function linked(page: Row, pageId: string) {
    if (page.id !== pageId) return fail("mismatch")
    const ig = page.instagram_business_account
    if (ig == null) return fail("empty")
    if (!record(ig) || !numeric(ig.id)) return fail("mismatch")
    return { id: ig.id, username: ig.username }
  }

  // Under Facebook Login, instagram_business_account can refer to a Creator.
  // IG User has no documented account_type field on this surface. A verified
  // type must be pinned server-side to a particular IG ID, never supplied by UI.
  async function identity(token: string, pageId: string, expectedUsername: string, expectedId?: string,
                          verifiedType?: VerifiedType, signal = deadline()): Promise<InstagramAccount> {
    const expected = handle(expectedUsername)
    if (!numeric(pageId) || !username(expected) || (expectedId !== undefined && !numeric(expectedId)) ||
        (verifiedType !== undefined && (!expectedId || !["BUSINESS", "MEDIA_CREATOR"].includes(verifiedType)))) return fail("input")
    const page = await send(token, "me", { fields: "id,instagram_business_account{id,username}" }, signal)
    const ig = linked(page, pageId)
    if ((expectedId && ig.id !== expectedId) || !username(ig.username) || ig.username.toLowerCase() !== expected.toLowerCase()) return fail("mismatch")
    return { pageId, id: ig.id, username: ig.username, accountType: verifiedType ?? "UNKNOWN" }
  }

  async function grant(userToken: string, pageId: string, expectedUsername: string): Promise<{ token: string; account: InstagramAccount }> {
    if (!numeric(pageId) || !username(handle(expectedUsername))) return fail("input")
    const signal = deadline()
    const { data } = await send(userToken, "me/permissions", { fields: "permission,status", limit: "100" }, signal)
    if (!Array.isArray(data) || data.length > 100 || !data.every(record)) return fail("unavailable")
    for (const permission of required) {
      const rows = data.filter(row => row.permission === permission)
      if (rows.length !== 1 || rows[0]?.status !== "granted") return fail("permissions")
    }
    const page = await send(userToken, pageId, { fields: "id,access_token,instagram_business_account" }, signal)
    const ig = linked(page, pageId)
    if (!opaque(page.access_token) || page.access_token === userToken) return fail("permissions")
    const account = await identity(page.access_token, pageId, expectedUsername, ig.id, undefined, signal)
    return { token: page.access_token, account }
  }

  function verify(token: string, account: InstagramAccount, signal: AbortSignal) {
    if (!record(account) || !numeric(account.id) || !username(account.username) ||
        !["BUSINESS", "MEDIA_CREATOR", "UNKNOWN"].includes(account.accountType)) return fail("input")
    return identity(token, account.pageId, account.username, account.id,
      account.accountType === "UNKNOWN" ? undefined : account.accountType, signal)
  }

  async function create(token: string, account: InstagramAccount, media: InstagramInput): Promise<string> {
    if (!record(account)) return fail("input")
    const form = mediaForm(media, account.accountType)
    const signal = deadline()
    const verified = await verify(token, account, signal)
    const receipt = await send(token, verified.id + "/media", {}, signal, form)
    return numeric(receipt.id) ? receipt.id : fail("unknown")
  }

  async function status(token: string, containerId: string, signal = deadline()): Promise<InstagramStatus> {
    if (!numeric(containerId)) return fail("input")
    const row = await send(token, containerId, { fields: "id,status_code" }, signal)
    if (row.id !== containerId) return fail("mismatch")
    switch (row.status_code) {
      case "IN_PROGRESS": case "FINISHED": case "ERROR": case "EXPIRED": case "PUBLISHED":
        return row.status_code
      default: return fail("unavailable")
    }
  }

  // The caller must durably claim this exact approved container first. If the
  // receipt is ambiguous, reconcile its status before allowing any new action.
  async function publish(token: string, account: InstagramAccount, containerId: string): Promise<string> {
    if (!numeric(containerId)) return fail("input")
    const signal = deadline()
    const verified = await verify(token, account, signal)
    const state = await status(token, containerId, signal)
    if (state === "PUBLISHED") return fail("unknown")
    if (state !== "FINISHED") return fail(state === "IN_PROGRESS" ? "unavailable" : "denied")
    const receipt = await send(token, verified.id + "/media_publish", {}, signal, { creation_id: containerId })
    return numeric(receipt.id) ? receipt.id : fail("unknown")
  }

  async function results(token: string, account: InstagramAccount, mediaId: string): Promise<InstagramResult> {
    if (!numeric(mediaId)) return fail("input")
    const signal = deadline()
    const verified = await verify(token, account, signal)
    const media = await send(token, mediaId, { fields: "id,owner,username,permalink,media_product_type" }, signal)
    if (media.id !== mediaId || !record(media.owner) || media.owner.id !== verified.id ||
        (media.username !== undefined && (!username(media.username) || media.username.toLowerCase() !== verified.username.toLowerCase()))) return fail("mismatch")
    const kind = media.media_product_type
    if (kind !== "STORY" && kind !== "FEED" && kind !== "REELS") return fail("mismatch")
    const metrics = kind === "STORY" ? "views,reach,shares" : "views,reach,shares,likes,comments,saved"
    const { data } = await send(token, mediaId + "/insights", { metric: metrics }, signal)
    if (!Array.isArray(data) || data.length > 100 || !data.every(record)) return fail("unavailable")
    return {
      permalink: permalink(media.permalink, verified.username),
      views: metric(data, "views"), reach: metric(data, "reach"), shares: metric(data, "shares"),
      likes: kind === "STORY" ? null : metric(data, "likes"),
      comments: kind === "STORY" ? null : metric(data, "comments"),
      saved: kind === "STORY" ? null : metric(data, "saved"),
    }
  }
  // Only counters on this verified professional account. Missing fields stay
  // unknown; neither pagination links nor captions are requested or followed.
  async function research(token:string, account:InstagramAccount) {
    const signal=AbortSignal.timeout(8_000)
    const verified=await verify(token,account,signal)
    const observed=new Date().toISOString()
    const count=(value:unknown)=>typeof value==="number" && Number.isSafeInteger(value) && value>=0 ? value : null
    const stats=await send(token,verified.id,{fields:"id,followers_count,media_count"},signal).catch(()=>null)
    if(stats && stats.id!==verified.id)return fail("mismatch")
    const currentFollowers=count(stats?.followers_count), mediaCount=count(stats?.media_count)
    const media=await send(token,verified.id+"/media",{
      fields:"id,owner,timestamp,media_product_type,like_count,comments_count",limit:"12",
    },signal).catch(()=>null)
    const seen=new Set<string>()
    const rows=Array.isArray(media?.data) ? media.data.slice(0,12) : []
    const posts=rows.flatMap((row:unknown)=>{
      if(!record(row)||!numeric(row.id)||seen.has(row.id)||!record(row.owner)||row.owner.id!==verified.id||
        typeof row.timestamp!=="string"||!/^\d{4}-\d\d-\d\dT/.test(row.timestamp)||
        (row.media_product_type!=="FEED" && row.media_product_type!=="REELS"))return []
      const at=Date.parse(row.timestamp)
      if(!Number.isFinite(at)||at>Date.now())return []
      seen.add(row.id)
      return [{id:row.id,publishedAt:new Date(at).toISOString(),format:row.media_product_type,
        likes:count(row.like_count),comments:count(row.comments_count)}]
    })
    // Up to three additional bounded read-only queries, under the original
    // deadline. Never treat an absent lifetime counter as a measured zero.
    const publishedSample=await Promise.all(posts.map(async({id,...post},i)=>{
      const insights=i<3 ? await send(token,id+"/insights",{metric:"reach,views,shares,saved"},signal).catch(()=>null) : null
      const data=Array.isArray(insights?.data) && insights.data.length<=20 && insights.data.every(record) ? insights.data : []
      return {...post,reach:metric(data,"reach"),views:metric(data,"views"),shares:metric(data,"shares"),saved:metric(data,"saved")}
    }))
    if(currentFollowers===null && mediaCount===null && !publishedSample.length)return null
    return {source:"Instagram",observed,currentFollowers,mediaCount,publishedSample}
  }
  return { grant, identity, create, status, publish, results, research }
}

export function instagramProvider(version:string, transport:typeof fetch=fetch, appSecret?:string) {
  const {grant,identity,create,status,publish,results}=instagramClient(version,transport,appSecret)
  return {grant,identity,create,status,publish,results}
}

export function instagramResearch(version:string, token:string, account:InstagramAccount, appSecret:string, transport:typeof fetch=fetch) {
  return instagramClient(version,transport,appSecret).research(token,account)
}
