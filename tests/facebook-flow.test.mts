import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import test from "node:test"
import { load } from "cheerio"
import sharp from "sharp"
import { createFacebook, type FacebookPage } from "../src/infrastructure/meta/facebook"
import type { FBConnection, FBPhoto, FBPost, FBScope, FBStorage } from "../src/infrastructure/meta/facebook-types"
import { facebookFlow } from "../src/infrastructure/web/facebook-flow"

const origin = "https://app.unda.pro"
const callback = "/api/meta/callback"
const owner = { id: "123", name: "UNDA", businessId: "321", businessName: "Owner" }
const reviewer = { id: "456", name: "Review Page", businessId: "654", businessName: "Review Business" }
const userToken = "private-user-token"
const pageToken = "private-page-token"
const code = "private-oauth-code"
const appSecret = "private-test-app-secret"
const credential = /private-(user-token|page-token|oauth-code|test-app-secret)/

function memory(scope: FBScope) {
  let connection: FBConnection | null = null
  let pending = "", selection = "", token = ""
  const posts = new Map<string, FBPost>(), images = new Map<string, FBPhoto>()
  const matches = (s: FBScope) => s.sessionId === scope.sessionId && s.brandId === scope.brandId &&
    s.ownerId === scope.ownerId && s.review === scope.review
  const store: FBStorage = {
    async start(s) { assert.ok(matches(s)); return pending = "fb_" + randomBytes(30).toString("base64url") },
    async consume(s, state) {
      if (!matches(s) || !state || pending !== state) return false
      pending = ""
      return true
    },
    async select(s, t) {
      assert.ok(matches(s))
      token = t
      return selection = randomBytes(32).toString("base64url")
    },
    async peek(s, key) { return matches(s) && key && key === selection ? token : null },
    async take(s, key) {
      if (!matches(s) || !key || key !== selection) return null
      selection = ""
      return token
    },
    async bind(s, c) { assert.ok(matches(s)); connection = structuredClone(c) },
    async connection(s) { return matches(s) ? structuredClone(connection) : null },
    async disconnect(s, pageId) {
      if (!matches(s) || pageId !== connection?.page.id) return false
      connection = null
      return true
    },
    async draft(s, pageId, message, photo) {
      if (!matches(s) || !connection || connection.page.id !== pageId) throw new Error("bad scope")
      const id = randomUUID()
      const draft: FBPost = { id, page: connection.page, message, photo: !!photo, postId: null,
        createdAt: new Date().toISOString(), status: "draft", result: null, measuredAt: null }
      posts.set(id, draft)
      if (photo) images.set(id, photo)
      return structuredClone(draft)
    },
    async post(s,id) { return matches(s) ? structuredClone(posts.get(id) ?? null) : null },
    async list(s) { return matches(s) ? structuredClone([...posts.values()].reverse()) : [] },
    async photo(s,id) { return matches(s) ? images.get(id) ?? null : null },
    async claim(s,id,pageId) {
      const draft = posts.get(id)
      if (!matches(s) || draft?.status !== "draft" || connection?.page.id !== pageId ||
          draft.page.id !== pageId || draft.page.businessId !== connection.page.businessId) return false
      draft.status = "sending"
      return true
    },
    async finish(s,id,status,postId) {
      const post = posts.get(id)
      if (!matches(s) || post?.status !== "sending") throw new Error("invalid transition")
      Object.assign(post, { status, postId })
    },
    async measured(s,id,result) {
      const post = posts.get(id)
      if (!matches(s) || post?.status !== "published") throw new Error("unpublished")
      Object.assign(post, { result, measuredAt: new Date().toISOString() })
    },
    async clearReview() { throw new Error("unexpected") },
  }
  return { store, posts, images }
}

function stubGraph(page: FacebookPage) {
  const calls: Request[] = [], writes: Request[] = []
  const postId = page.id + "_999"
  const mode = { failure: "", views: 23, pageToken }
  const graph = createFacebook({ appId: "112", appSecret, configId: "664", businessId: owner.businessId,
    version: "v27.0", redirectUri: origin + callback }, async (input, init) => {
    const r = new Request(input,init)
    calls.push(r)
    const url = new URL(r.url)
    const route = url.pathname.replace("/v27.0/", "")
    const params = url.searchParams
    const json = (value: unknown) => Response.json(value)
    const list = (...data: unknown[]) => json({ data })
    if (route === "oauth/access_token") {
      const grant = new URLSearchParams(await r.text())
      return grant.get("code") === code ? json({ access_token: userToken, expires_in: 5_000_000 }) : json({})
    }
    if (route === "me/permissions") return list(...["business_management","pages_show_list",
      "pages_read_engagement","pages_manage_posts","read_insights"].map(permission => ({ permission,status:"granted" })))
    if (route === "me/businesses") return list({ id: page.businessId, name: page.businessName })
    if (route === "me/accounts") return list({ id:page.id, name:page.name, tasks:["CREATE_CONTENT"] })
    if (route === page.businessId + "/owned_pages") return list({ id:page.id, name:page.name })
    if (route === page.id) return json({ id:page.id, access_token:mode.pageToken })
    if (route === "me" && mode.failure === "expired")
      return Response.json({error:{code:190,message:pageToken}}, {status:400})
    if (route === "me") return json({ id:mode.failure === "mismatch" ? "789" : page.id, name:page.name })
    if (r.method === "POST" && [page.id + "/feed",page.id + "/photos"].includes(route)) {
      writes.push(r)
      if (mode.failure === "lost") throw new Error(pageToken)
      if (mode.failure === "denied") return Response.json({error:{code:200,message:pageToken}}, {status:400})
      return json(route.endsWith("photos") ? {id:"770",post_id:postId} : {id:postId})
    }
    if (mode.failure === "metrics") throw new Error(pageToken)
    if (route === postId) return json({ id:postId,is_published:true,permalink_url:"https://www.facebook.com/brand/posts/999",
      comments:{summary:{total_count:0}}, reactions:{summary:{total_count:2}}, shares:{count:1} })
    if (route === postId + "/insights") return list({name:params.get("metric"),period:"lifetime",
      values:[{value:params.get("metric") === "post_media_view" ? mode.views : 14}]})
    throw new Error("unexpected Graph request")
  })
  return { graph, calls, writes, mode, postId }
}

// Submit the server-rendered fields. Do not reproduce the CSRF algorithm in tests.
function fields(html: string, action: string) {
  const $ = load(html)
  const form = $('button[name=action][value="' + action + '"]').first().closest("form")
  assert.equal(form.length,1,"missing form for " + action)
  const params = new URLSearchParams({action})
  form.find('input[type="hidden"]').each((_,input) => {
    params.set($(input).attr("name")!, $(input).attr("value")!)
  })
  assert.ok(params.get("csrf"))
  return params
}

function fixture(review = false) {
  const scope = review ? { ownerId:"review",brandId:"review",sessionId:"a".repeat(64),review } :
    { ownerId:"owner-1",brandId:"brand-1",sessionId:"session-1",review }
  const assets = { businessId:owner.businessId, pageId:owner.id, review }
  const path = review ? "/api/meta/review" : "/api/meta/trial"
  const page = review ? reviewer : owner
  const db = memory(scope)
  const api = stubGraph(page)
  const deps = { scope, assets, store:db.store, graph:api.graph, canPublish:true, key:randomBytes(32).toString("base64") }
  const cookies = new Map<string,string>()
  async function request(url: string, body?: FormData | URLSearchParams, from = origin) {
    const headers = new Headers({ cookie:[...cookies].map(([k,v])=> k + "=" + v).join("; ") })
    if (body) headers.set("origin",from)
    const req = new Request(new URL(url,origin),body ? {method:"POST",headers,body} : {headers})
    const res = await facebookFlow(req, {...deps,scope:{...deps.scope}})
    for (const item of res.headers.getSetCookie()) {
      assert.match(item,/^__Host-unda-fb-(route|choice)=/)
      for (const attribute of ["Secure","HttpOnly","SameSite=Lax","Path=/"]) assert.ok(item.split("; ").includes(attribute))
      const [name,value] = item.split(";")[0]!.split("=")
      if (name && value) cookies.set(name,value)
      else if (name) cookies.delete(name)
    }
    assert.doesNotMatch(JSON.stringify([...res.headers]),credential)
    return res
  }
  async function html(url: string, body?: FormData | URLSearchParams) {
    const res = await request(url,body)
    assert.equal(res.status,200,url)
    assert.match(res.headers.get("cache-control") ?? "",/no-store/)
    const text = await res.text()
    assert.doesNotMatch(text,credential)
    return text
  }
  async function start() {
    const login = await html(path, fields(await html(path),"start"))
    const link = load(login)('a[href^="https://www.facebook.com/"]').attr("href")
    assert.ok(link)
    const state = new URL(link).searchParams.get("state")
    assert.match(state ?? "",/^fb_[\w-]{40}$/)
    assert.equal(cookies.get("__Host-unda-fb-route"),review ? "review" : "owner")
    return callback + "?code=" + code + "&state=" + state
  }
  async function select() {
    const before = api.calls.length
    const cb = await start()
    const res = await request(cb)
    assert.equal(res.status,303)
    assert.match(cookies.get("__Host-unda-fb-choice") ?? "",/^[\w-]{43}$/)
    const url = res.headers.get("location")!
    assert.match(url,/tab=select/)
    assert.ok(!url.includes(cookies.get("__Host-unda-fb-choice")!))
    const choice = await html(url)
    assert.ok(choice.includes(page.name))
    assert.ok(!api.calls.slice(before).some(r=>new URL(r.url).searchParams.get("fields")?.includes("access_token")))
    return { cb,choice }
  }
  async function connect() {
    const {choice} = await select()
    const res = await request(path,fields(choice,"select"))
    assert.equal(res.status,303)
    assert.equal((await db.store.connection(scope))?.token,pageToken)
    assert.equal(api.writes.length,0)
  }
  async function draft(message = "სატესტო პოსტი", file?: Blob) {
    const body = new FormData()
    fields(await html(path + "?tab=posts"),"draft").forEach((v,k)=>body.set(k,v))
    body.set("message",message)
    if(file)body.set("photo",file,"sample.png")
    const res = await request(path,body)
    assert.equal(res.status,303)
    const url = res.headers.get("location")!
    assert.match(url,/tab=preview/)
    const id = new URL(url,origin).searchParams.get("id")!
    assert.equal(db.posts.get(id)?.status,"draft")
    const preview = await html(url)
    return { id,preview,url }
  }
  return { path, page, scope, deps, cookies, request, html, start, select, connect, draft, ...db, ...api }
}

for (const review of [false,true]) test((review ? "Reviewer" : "Owner") + " connects, previews, confirms once, sees provider receipt, refreshes and disconnects", async () => {
  const f = fixture(review)
  await f.connect()
  const message = "პოსტი <b>UNDA</b> & 🌱"
  const { preview,id } = await f.draft(message)
  assert.ok(preview.includes("&lt;b&gt;UNDA&lt;/b&gt;"))
  assert.equal(f.writes.length,0)
  const approve = fields(preview,"publish")
  assert.equal(approve.get("id"),id)
  assert.equal(approve.get("pageId"),f.page.id)
  const sent = await f.request(f.path,approve)
  assert.equal(sent.status,303)
  assert.match(sent.headers.get("location") ?? "",/tab=results/)
  assert.equal(f.posts.get(id)?.status,"published")
  assert.equal(f.posts.get(id)?.postId,f.postId)
  assert.equal(f.posts.get(id)?.result?.views,23)
  const results = await f.html(sent.headers.get("location")!)
  assert.ok(results.includes("https://www.facebook.com/" + f.page.id + "/posts/999"))
  assert.ok(results.includes("<dd>0</dd>"))
  f.mode.views = 42
  await f.request(f.path,fields(results,"refresh"))
  assert.equal(f.posts.get(id)?.result?.views,42)
  await f.request(f.path,approve)
  assert.equal(f.writes.length,1)
  assert.equal((await f.writes[0]!.formData()).get("message"),message)
  const disconnect = fields(await f.html(f.path + "?tab=disconnect"),"disconnect")
  const forged = new URLSearchParams(disconnect)
  forged.set("csrf",fields(results,"refresh").get("csrf")!)
  assert.equal((await f.request(f.path,forged)).status,403)
  assert.equal((await f.store.connection(f.scope))?.page.id,f.page.id)
  await f.request(f.path,disconnect)
  assert.equal(await f.store.connection(f.scope),null)
  assert.equal(f.posts.get(id)?.status,"published")
  assert.equal(f.writes.length,1)
})

test("renewal keeps the existing Page connected through cancellation and replaces credentials only on confirmation", async () => {
  for (const review of [false,true]) {
    const f = fixture(review)
    await f.connect()
    const current = () => f.store.connection(f.scope)
    const existing = await current()
    assert.ok(existing)
    f.mode.pageToken = pageToken + "-renewed"
    const cancelled = await f.select()
    assert.deepEqual(await current(),existing)
    const cancel = await f.request(f.path,fields(cancelled.choice,"cancel"))
    assert.equal(cancel.status,303)
    assert.match(cancel.headers.get("location") ?? "",/cancelled/)
    assert.deepEqual(await current(),existing)
    const renewal = await f.select()
    assert.deepEqual(await current(),existing)
    const select = fields(renewal.choice,"select")
    assert.equal(select.get("pageId"),existing.page.id)
    assert.equal((await f.request(f.path,select)).status,303)
    assert.deepEqual(await current(),{...existing,token:f.mode.pageToken})
    assert.equal(f.writes.length,0)
  }
})

test("OAuth state belongs to the initiating session, is single-use and cannot be silently exchanged twice", async () => {
  const f = fixture()
  const cb = await f.start()
  f.deps.scope = {...f.scope,sessionId:"other-session"}
  await f.request(cb)
  assert.equal(f.calls.length,0)
  f.deps.scope = f.scope
  const second = await f.start()
  await f.request(second)
  await f.request(second)
  assert.equal(f.calls.filter(r=>r.url.endsWith("/oauth/access_token")).length,1)
  assert.equal(await f.store.connection(f.scope),null)
})

test("cancellation and unlisted or unbound Page selections never obtain a Page credential", async () => {
  for (const action of ["cancel","forged","cookie"]) {
    const f = fixture(true)
    const {choice} = await f.select()
    const form = fields(choice,action === "cancel" ? "cancel" : "select")
    if (action === "forged") form.set("pageId",owner.id)
    if (action === "cookie") f.cookies.delete("__Host-unda-fb-choice")
    await f.request(f.path,form)
    assert.equal(await f.store.connection(f.scope),null)
    assert.ok(!f.calls.some(r=>new URL(r.url).searchParams.get("fields")?.includes("access_token")))
  }
})

test("foreign origin, invalid CSRF and duplicate actions cannot start OAuth", async () => {
  const f = fixture()
  const start = fields(await f.html(f.path),"start")
  assert.equal((await f.request(f.path,start,"https://other.invalid")).status,403)
  const bad = new URLSearchParams(start)
  bad.set("csrf","x".repeat(43))
  assert.ok((await f.request(f.path,bad)).status >= 400)
  start.append("action","start")
  assert.ok((await f.request(f.path,start)).status >= 400)
  assert.equal(f.cookies.has("__Host-unda-fb-route"),false)
})

test("approval is bound to preview, session, draft and Page and guarded by server-side publishing switch", async () => {
  const f = fixture()
  await f.connect()
  const first = await f.draft("one"), second = await f.draft("two")
  const approve = fields(first.preview,"publish")
  for (const [k,v] of [["id",second.id],["pageId",reviewer.id],["csrf",fields(second.preview,"publish").get("csrf")!]] as const) {
    const wrong = new URLSearchParams(approve)
    wrong.set(k,v)
    await f.request(f.path,wrong)
  }
  await f.request(f.path,approve,"https://other.invalid")
  f.deps.scope = {...f.scope,sessionId:"other-session"}
  await f.request(f.path,approve)
  f.deps.scope = f.scope
  f.deps.canPublish = false
  assert.ok(!(await f.html(first.url)).includes('value="publish"'))
  await f.request(f.path,approve)
  assert.equal(f.writes.length,0)
  assert.ok([...f.posts.values()].every(p=>p.status==="draft"))
})

test("double approval and a lost receipt never trigger a second publish, including after refresh", async () => {
  const f = fixture()
  await f.connect()
  const {preview,id} = await f.draft()
  f.mode.failure = "lost"
  const send = () => f.request(f.path,fields(preview,"publish"))
  await Promise.all([send(),send()])
  await send()
  assert.equal(f.posts.get(id)?.status,"unknown")
  assert.equal(f.posts.get(id)?.postId,null)
  assert.ok(!(await f.html(f.path + "?tab=results")).includes('value="publish"'))
  assert.equal(f.writes.length,1)
})

test("identity mismatch, confirmed rejection and post-publication metrics failure stay distinct", async () => {
  for (const failure of ["mismatch","denied","metrics"]) {
    const f = fixture()
    await f.connect()
    const {preview,id} = await f.draft()
    f.mode.failure = failure
    const res = await f.request(f.path,fields(preview,"publish"))
    assert.doesNotMatch(await res.text(),credential)
    assert.equal(f.writes.length,failure === "mismatch" ? 0 : 1)
    if (failure === "metrics") {
      assert.equal(f.posts.get(id)?.status,"published")
      assert.equal(f.posts.get(id)?.result,null)
      assert.equal(f.posts.get(id)?.postId,f.postId)
    } else {
      assert.equal(f.posts.get(id)?.postId,null)
      if (failure === "denied") assert.equal(f.posts.get(id)?.status,"rejected")
    }
  }
})

test("approved image matches the private sanitized preview byte for byte and cannot cross reviewer sessions", async () => {
  const f = fixture(true)
  await f.connect()
  const bytes = await sharp({create:{ width:64,height:64,channels:3,background:"#119966" }}).png().withMetadata().toBuffer()
  const { preview,id } = await f.draft("With a photo",new Blob([new Uint8Array(bytes)],{type:"image/png"}))
  const url = load(preview)("img").attr("src")
  assert.ok(url?.includes(id))
  const photo = await f.request(url!)
  assert.equal(photo.status,200)
  assert.match(photo.headers.get("cache-control") ?? "",/no-store/)
  const approved = Buffer.from(await photo.arrayBuffer())
  assert.equal((await sharp(approved).metadata()).exif,undefined)
  f.deps.scope = {...f.scope,sessionId:"b".repeat(64)}
  assert.ok((await f.request(url!)).status >= 400)
  f.deps.scope = f.scope
  await f.request(f.path,fields(preview,"publish"))
  assert.equal(f.writes.length,1)
  const body = await f.writes[0]!.formData()
  assert.equal(body.get("caption"),"With a photo")
  const attachment = body.get("source")
  assert.ok(attachment instanceof Blob)
  assert.deepEqual(Buffer.from(await attachment.arrayBuffer()),approved)
})

test("reviewer and owner routes reject exchanged cookies and out-of-scope stored Page credentials", async () => {
  for (const review of [false,true]) {
    const f = fixture(review)
    const cb = await f.start()
    f.cookies.set("__Host-unda-fb-route",review ? "owner" : "review")
    const res = await f.request(cb)
    assert.equal(res.status,303)
    assert.match(res.headers.get("location") ?? "",/expired/)
    assert.equal(f.calls.length,0)
    await f.store.bind(f.scope,{ page:review ? owner : reviewer, token:pageToken })
    assert.equal((await f.request(f.path)).status,403)
    assert.equal(f.calls.length,0)
  }
})

test("malformed photos, oversized text and blank drafts never reach storage or publishing", async () => {
  const f = fixture()
  await f.connect()
  const html = await f.html(f.path + "?tab=posts")
  const invalid = new Blob(["not a photo"],{type:"image/png"})
  const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'],{type:"image/svg+xml"})
  for (const [message,file] of [["  "],["ა".repeat(5001)],["text",invalid],["text",svg]] as const) {
    const body = new FormData()
    fields(html,"draft").forEach((v,k)=>body.set(k,v))
    body.set("message",message)
    if(file)body.set("photo",file,"test.png")
    assert.equal((await f.request(f.path,body)).status,400)
  }
  assert.equal(f.posts.size,0)
  assert.equal(f.writes.length,0)
})

test("expired Page credentials invalidate the connection before Facebook receives a post", async () => {
  const f = fixture()
  await f.connect()
  const {preview} = await f.draft()
  f.mode.failure = "expired"
  const res = await f.request(f.path,fields(preview,"publish"))
  assert.match(res.headers.get("location") ?? "",/reauthorize/)
  assert.equal(await f.store.connection(f.scope),null)
  assert.equal(f.writes.length,0)
})

test("lost storage receipt cannot turn a successful send into a retryable draft", async () => {
  const f = fixture(true)
  await f.connect()
  const {preview,id} = await f.draft()
  f.store.finish = async () => { throw new Error("offline") }
  const approve = fields(preview,"publish")
  const res = await f.request(f.path,approve)
  assert.match(res.headers.get("location") ?? "",/uncertain/)
  assert.equal(f.posts.get(id)?.status,"sending")
  await f.request(f.path,approve)
  assert.equal(f.writes.length,1)
})
