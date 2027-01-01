import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import test from "node:test"
import { load } from "cheerio"
import sharp from "sharp"
import { createFacebook, type FacebookPage } from "../src/infrastructure/meta/facebook"
import type { FBConnection, FBPhoto, FBPost, FBScope, FBStorage } from "../src/infrastructure/meta/facebook-types"
import { studioMeta, studioProof } from "../src/infrastructure/meta/studio-meta"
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
  const cardImages = new Map<string,{post:string; photo:FBPhoto}>()
  const draftVisuals = new Map<string,string[]>()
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
    async draft(s, pageId, message, photo, options = {}) {
      if (!matches(s) || !connection || connection.page.id !== pageId) throw new Error("bad scope")
      const id = randomUUID()
      const draft: FBPost = { id, page: connection.page, message, photo: !!photo, postId: null,
        createdAt: new Date().toISOString(), status: "draft", result: null, measuredAt: null }
      if (options.scheduledAt) draft.scheduledAt = options.scheduledAt
      if (options.story) draft.story = true
      if (options.cards) draft.cards = options.cards.map(({ title, link, photo }) => {
        const image = randomBytes(32).toString("base64url")
        cardImages.set(image, {post:id,photo:structuredClone(photo)})
        return { title, link, image }
      })
      posts.set(id, draft)
      draftVisuals.set(id,[...options.visualIds ?? []])
      if (photo) images.set(id, structuredClone(photo))
      return structuredClone(draft)
    },
    async post(s,id) { return matches(s) ? structuredClone(posts.get(id) ?? null) : null },
    async list(s) { return matches(s) ? structuredClone([...posts.values()].reverse()) : [] },
    async photo(s,id) { return matches(s) ? images.get(id) ?? null : null },
    async cardPhoto(s,image) { return matches(s) ? cardImages.get(image)?.photo ?? null : null },
    async publicPhoto(image) {
      const found = cardImages.get(image)
      if (!found || scope.review) return null
      const post = posts.get(found.post)
      return post && ["sending","unknown","published","scheduled"].includes(post.status) ? found.photo : null
    },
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
      if(status==="published") post.publishedAt=new Date().toISOString()
    },
    async confirmPublished(s,id,postId) {
      const post = posts.get(id)
      if (!matches(s) || post?.status !== "scheduled" || post.postId !== postId ||
        post.page.id !== connection?.page.id || post.page.businessId !== connection.page.businessId) return false
      post.status = "published"
      return true
    },
    async measured(s,id,result) {
      const post = posts.get(id)
      if (!matches(s) || post?.status !== "published") throw new Error("unpublished")
      Object.assign(post, { result, measuredAt: new Date().toISOString() })
    },
    async clearReview() { throw new Error("unexpected") },
  }
  return { store, posts, images, draftVisuals }
}

function stubGraph(page: FacebookPage, choosing=false) {
  const calls: Request[] = [], writes: Request[] = []
  const postId = page.id + "_999"
  const mode = { failure: "", views: 23, pageToken, published:true, scheduledSeconds:0, canCustomize:true }
  const graph = createFacebook({ appId: "112", appSecret, configId: "664", ...(choosing?{}:{businessId:owner.businessId}),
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
    if (route === "" && params.get("fields")==="ownership_permissions{can_customize_link_posts}") {
      return json({ id:params.get("id"), ownership_permissions:{can_customize_link_posts:mode.canCustomize} })
    }
    if (r.method === "POST" && route===page.id+"/photo_stories") {
      writes.push(r)
      if (mode.failure==="lostStory") throw new Error(pageToken)
      if (mode.failure==="storyDenied") return Response.json({error:{code:200}},{status:403})
      return json({success:true,post_id:"999"})
    }
    if (route===page.id+"/stories") return list({post_id:"999",status:"PUBLISHED",url:"https://www.facebook.com/stories/123/UzpfSVNDOjc4OQ==/"})
    if (r.method === "POST" && [page.id + "/feed",page.id + "/photos"].includes(route)) {
      writes.push(r)
      if (route.endsWith("photos")) {
        const media=await r.clone().formData()
        if(media.get("published")==="false" && !media.has("scheduled_publish_time")) return json({id:"770"})
      }
      if (mode.failure === "lost") throw new Error(pageToken)
      if (mode.failure === "denied") return Response.json({error:{code:200,message:pageToken}}, {status:400})
      return json(route.endsWith("photos") ? {id:"770",post_id:postId} : {id:postId})
    }
    if (mode.failure === "metrics") throw new Error(pageToken)
    if (route === postId) return json({ id:postId,is_published:mode.published,scheduled_publish_time:mode.scheduledSeconds,
      permalink_url:"https://www.facebook.com/brand/posts/999",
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

function fixture(review = false, brandRoute?: string, choosing=false) {
  const scope = review ? { ownerId:"review",brandId:"review",sessionId:"a".repeat(64),review } :
    { ownerId:"owner-1",brandId:brandRoute ?? "brand-1",sessionId:"session-1",review }
  const assets = choosing?{businessId:"",pageId:"",review,choosing:true as const}:{ businessId:owner.businessId, pageId:owner.id, review }
  const path = review ? "/api/meta/review" : "/api/meta/trial" + (brandRoute ? "?brand="+encodeURIComponent(brandRoute) : "")
  const tab = path + (brandRoute ? "&" : "?") + "tab="
  const page = review ? reviewer : owner
  const db = memory(scope)
  const api = stubGraph(page,choosing)
  const library = new Map<string,FBPhoto>()
  const reads:string[] = []
  const deps = { scope, assets, store:db.store, graph:api.graph, canPublish:true, key:randomBytes(32).toString("base64"),
    ...(brandRoute ? {brandRoute} : {}), excluded:[] as {businessId:string;pageId:string}[],
    async seed() { return "" },
    async visuals() { return [...library.keys()].map((id,i)=>({id,label:"Visual "+(i+1),ratio:"1:1"})) },
    async asset(id:string) { reads.push(id); return library.get(id) ?? null }
  }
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
  async function compose(carousel = false) {
    const body = new FormData()
    const form = await html(tab + "posts" + (carousel ? "&format=carousel" : ""))
    fields(form,"draft").forEach((v,k)=>body.set(k,v))
    return body
  }
  async function edit(id:string) {
    const form = await html(tab + "edit&id=" + id)
    const body = new FormData()
    fields(form,"draft").forEach((v,k)=>body.set(k,v))
    const $ = load(form)
    $('input[type=text],input[type=url],input[type=checkbox]:checked,textarea').each((_,input) => {
      body.set($(input).attr("name")!,String($(input).val() ?? ""))
    })
    return body
  }
  async function draft(message = "სატესტო პოსტი", file?: Blob) {
    const body = await compose()
    body.set("message",message)
    if(file)body.set("photo",file,"sample.png")
    return save(body)
  }
  async function save(body:FormData) {
    const res = await request(path,body)
    assert.equal(res.status,303)
    const url = res.headers.get("location")!
    assert.match(url,/tab=preview/)
    const id = new URL(url,origin).searchParams.get("id")!
    assert.equal(db.posts.get(id)?.status,"draft")
    const preview = await html(url)
    return { id,preview,url }
  }
  return { path, tab, page, scope, deps, cookies, request, html, start, select, connect, compose, edit, save, draft, library, reads, ...db, ...api }
}

test("secondary pages keep the brand across OAuth, every local link, asset, form and redirect", async () => {
  const brand = "rodo:1"
  const f = fixture(false, brand)
  const scoped = (url:string) => {
    assert.deepEqual(new URL(url,origin).searchParams.getAll("brand"), [brand], url)
  }
  const check = (html:string) => {
    const $ = load(html)
    for(const [selector,attr] of [["a[href]", "href"], ["form", "action"], ["img", "src"]] as const) {
      $(selector).each((_,el)=>{
        const value = $(el).attr(attr)!
        if(value.startsWith("/")) scoped(value)
        else assert.ok(!value.includes("brand="))
      })
    }
    assert.ok(!html.includes("The asylum Agency"))
  }
  check(await f.html(f.path))
  const {choice} = await f.select()
  check(choice)
  const binding = await f.request(f.path,fields(choice,"select"))
  scoped(binding.headers.get("location")!)
  const asset = randomUUID()
  f.library.set(asset, await sampleVisual())
  const composer = await f.html(f.path+"&tab=posts")
  check(composer)
  assert.ok(!composer.includes("format=carousel"))
  assert.equal((await f.request(f.path+"&tab=posts&format=carousel")).status,404)
  const forged = await f.compose()
  forged.set("format","carousel")
  assert.equal((await f.request(f.path,forged)).status,403)
  check(await f.html(f.path+"&tab=posts&format=story"))
  const body = await f.compose()
  body.set("message","ერთი ფოტო")
  body.set("asset",asset)
  const {preview,id,url} = await f.save(body)
  check(preview)
  scoped(url)
  const image = load(preview)("img").attr("src")!
  assert.equal((await f.request(image)).status,200)
  check(await f.html(f.path+"&tab=edit&id="+id))
  const published = await f.request(f.path,fields(preview,"publish"))
  const destination = published.headers.get("location")!
  scoped(destination)
  assert.equal(new URL(destination).searchParams.get("tab"), "results")
  check(await f.html(destination))
  const disconnect = await f.html(f.path+"&tab=disconnect")
  check(disconnect)
  const removal = await f.request(f.path, fields(disconnect,"disconnect"))
  scoped(removal.headers.get("location")!)
})

test("missing, duplicate, mismatched and injected brand selectors cannot switch scope", async () => {
  const f = fixture(false, "valiko")
  const path = "/api/meta/trial"
  const start = fields(await f.html(f.path),"start")
  for(const url of [path, path+"?brand=", f.path+"&brand=valiko", path+"?brand=other"]) {
    assert.equal((await f.request(url)).status,400)
    assert.equal((await f.request(url,start)).status,400)
  }
  const cb = await f.start()
  assert.equal((await f.request(cb+"&brand=valiko")).status,400)
  assert.equal(f.calls.length,0)
  assert.equal((await f.request(cb)).status,303)
  for(const other of [fixture(), fixture(true)]) {
    assert.equal((await other.request(other.path+"?brand=valiko")).status,400)
    assert.equal(other.calls.length,0)
  }
  f.deps.scope = {...f.scope,brandId:"other"}
  assert.equal((await f.request(f.path)).status,404)
})

test("reviewer cannot choose, read or reconnect a page or portfolio pinned to any owner brand", async () => {
  for (const excluded of [{businessId:"11",pageId:reviewer.id},{businessId:reviewer.businessId,pageId:"22"}]) {
    const f = fixture(true)
    const {choice} = await f.select()
    f.deps.excluded.push(excluded)
    assert.equal((await f.request(f.path,fields(choice,"select"))).status,409)
    assert.equal(await f.store.connection(f.scope), null)
    const cb = await f.request(await f.start())
    const pages = await f.request(cb.headers.get("location")!)
    assert.equal(pages.status,403)
    assert.ok(!(await pages.text()).includes(reviewer.name))
    await f.store.bind(f.scope,{page:reviewer,token:pageToken})
    assert.equal((await f.request(f.path)).status,403)
    const draft = await f.store.draft(f.scope,reviewer.id,"private message",await sampleVisual())
    await f.store.disconnect(f.scope, reviewer.id)
    assert.ok(!(await f.html(f.path+"?tab=posts")).includes("private message"))
    assert.equal((await f.request(f.path+"?photo="+draft.id)).status,404)
    assert.equal(f.writes.length,0)
  }
})

test("owner does not get an already posted seed with different line endings, reviewer seed stays available", async () => {
  const message = "ერთი ხაზი\n\nმეორე ხაზი"
  for (const review of [false,true]) {
    const f = fixture(review)
    await f.connect()
    f.deps.seed = async () => message.replaceAll("\n","\r\n")
    const editor = async () => load(await f.html(f.path+"?tab=posts"))("textarea[name=message]").val()
    assert.equal(await editor(),message)
    const {preview,id} = await f.draft(message)
    await f.request(f.path,fields(preview,"publish"))
    assert.equal(f.posts.get(id)?.status,"published")
    assert.equal(await editor(),review ? message : "")
    f.deps.seed = async () => message+"!"
    assert.equal(await editor(),message+"!")
    assert.equal(f.writes.length,1)
  }
})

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

async function sampleVisual(format:"webp"|"png"="webp") {
  const bytes = await sharp({create:{width:1280,height:960,channels:3,background:"#4477aa"}})
    .toFormat(format).withMetadata().toBuffer()
  return {mime:"image/"+format,bytes:new Uint8Array(bytes)}
}

function localTime(minutes:number) {
  const seconds = 60*(Math.floor(Date.now()/60000)+minutes)
  const iso = new Date(seconds*1000).toISOString()
  const schedule = new Date((seconds+4*3600)*1000).toISOString().slice(0,16)
  return {seconds,iso,schedule}
}

async function carouselForm(f:ReturnType<typeof fixture>,asset:string) {
  const form = await f.compose(true)
  assert.equal(form.get("format"),"carousel")
  form.set("message","UNDA Social")
  for (const i of [1,2]) {
    form.set("title"+i,"ბარათი "+i)
    form.set("link"+i,"https://unda.pro/")
    form.set("asset"+i,asset)
  }
  return form
}

test("a single saved visual is snapshotted once and publishes the exact private preview", async () => {
  const f = fixture()
  await f.connect()
  const asset = randomUUID()
  f.library.set(asset,await sampleVisual())
  f.library.set(randomUUID(),await sampleVisual())
  const composer = load(await f.html(f.path+"?tab=posts"))
  assert.equal(composer('select[name="asset"] option[value="'+asset+'"]').length,1)
  const body = await f.compose()
  body.set("message","ერთი ფოტო")
  body.set("asset",asset)
  const {preview,id} = await f.save(body)
  assert.deepEqual(f.draftVisuals.get(id),[asset])
  assert.deepEqual(f.reads,[asset])
  f.library.clear()
  const edit = await f.edit(id)
  edit.set("message","შეცვლილი ტექსტი")
  const revised = await f.save(edit)
  assert.deepEqual(f.draftVisuals.get(revised.id),[])
  assert.deepEqual(f.images.get(revised.id),f.images.get(id))
  const photo = await f.request(load(preview)('img[src*="?photo="]').attr("src")!)
  assert.equal(photo.status,200)
  const approved = Buffer.from(await photo.arrayBuffer())
  assert.equal(f.writes.length,0)
  await f.request(f.path,fields(preview,"publish"))
  assert.equal(f.posts.get(id)?.status,"published")
  assert.equal(f.writes.length,1)
  const attachment = (await f.writes[0]!.formData()).get("source")
  assert.ok(attachment instanceof Blob)
  assert.deepEqual(Buffer.from(await attachment.arrayBuffer()),approved)
  assert.deepEqual(f.reads,[asset])
})

test("a mixed carousel keeps private previews until consent, then sends the approved order and URLs once", async () => {
  const f = fixture()
  await f.connect()
  const asset = randomUUID()
  f.library.set(asset,await sampleVisual())
  const visual = await sampleVisual("png")
  const body = await carouselForm(f,asset)
  body.set("asset2","")
  body.set("photo2",new Blob([visual.bytes],{type:visual.mime}),"upload.png")
  body.set("title2","სურათი <b>2</b>")
  body.set("link2","https://unda.pro/?source=facebook")
  const {preview,id} = await f.save(body)
  const cards = f.posts.get(id)!.cards!
  assert.deepEqual(f.draftVisuals.get(id),[asset])
  assert.equal(cards.length,2)
  assert.deepEqual(f.reads,[asset])
  f.library.clear()
  assert.ok(preview.includes("სურათი &lt;b&gt;2&lt;/b&gt;"))
  const src = load(preview)('img[src*="?card="]').toArray().map(image=>image.attribs.src!)
  assert.equal(src.length,2)
  const bytes:Buffer[] = []
  for (const [i,card] of cards.entries()) {
    assert.equal(new URL(src[i]!,origin).searchParams.get("card"),card.image)
    assert.equal(await f.store.publicPhoto(card.image),null)
    const response = await f.request(src[i]!)
    assert.equal(response.status,200)
    assert.match(response.headers.get("cache-control") ?? "",/no-store/)
    const image = Buffer.from(await response.arrayBuffer())
    const metadata = await sharp(image).metadata()
    assert.equal(metadata.width,metadata.height)
    assert.equal(metadata.exif,undefined)
    bytes.push(image)
  }
  assert.equal(f.writes.length,0)
  const approval = fields(preview,"publish")
  const sent = await f.request(f.path,approval)
  assert.equal(sent.status,303)
  assert.equal(f.posts.get(id)?.status,"published")
  await f.request(f.path,approval)
  assert.equal(f.writes.length,1)
  const data = await f.writes[0]!.formData()
  assert.equal(data.get("message"),"UNDA Social")
  assert.equal(data.get("multi_share_optimized"),"false")
  assert.deepEqual(JSON.parse(String(data.get("child_attachments"))),cards.map(card=>({
    name:card.title,link:card.link,picture:origin+"/api/meta/media/"+card.image
  })))
  for (const [i,card] of cards.entries()) {
    assert.deepEqual(Buffer.from((await f.store.publicPhoto(card.image))!.bytes),bytes[i])
  }
  assert.equal(f.posts.get(id)?.result?.views,23)
  assert.deepEqual(f.reads,[asset])
})

test("carousel tracks each selected visual once, excluding retained snapshots and uploads on edit", async () => {
  const f = fixture()
  await f.connect()
  const original = randomUUID(), replacement = randomUUID(), extra = randomUUID()
  const visual = await sampleVisual("png")
  for (const id of [original,replacement,extra]) f.library.set(id,visual)
  const first = await f.save(await carouselForm(f,original))
  assert.deepEqual(f.draftVisuals.get(first.id),[original])
  f.library.delete(original)
  const unchanged = await f.save(await f.edit(first.id))
  assert.deepEqual(f.draftVisuals.get(unchanged.id),[])
  const body = await f.edit(unchanged.id)
  for (const index of [2,3,4,5]) {
    body.set("title"+index,"ბარათი "+index)
    body.set("link"+index,"https://unda.pro/")
  }
  body.set("asset2",replacement)
  body.set("asset3",replacement)
  body.set("asset4",extra)
  body.set("photo5",new Blob([visual.bytes],{type:visual.mime}),"fresh.png")
  const revised = await f.save(body)
  assert.deepEqual(f.draftVisuals.get(revised.id),[replacement,extra])
  assert.equal(f.posts.get(revised.id)?.cards?.length,5)
  assert.equal(f.writes.length,0)
})

test("a revoked link permission after preview prevents claiming or publishing a carousel", async () => {
  const f = fixture()
  await f.connect()
  const asset = randomUUID()
  f.library.set(asset,await sampleVisual())
  const {preview,id,url} = await f.save(await carouselForm(f,asset))
  const approve = fields(preview,"publish")
  f.mode.canCustomize = false
  assert.equal(load(await f.html(url))('button[value="publish"]').length,0)
  await f.request(f.path,approve)
  assert.equal(f.writes.length,0)
  assert.equal(f.posts.get(id)?.status,"draft")
  assert.equal(await f.store.publicPhoto(f.posts.get(id)!.cards![0]!.image),null)
})

test("native scheduled publishing uses Tbilisi time, refresh verifies delivery without a second write", async () => {
  const f = fixture()
  await f.connect()
  const {schedule,iso,seconds} = localTime(90)
  const form = await f.compose()
  form.set("message","დაგეგმილი პოსტი")
  form.set("schedule",schedule)
  const {preview,id} = await f.save(form)
  assert.equal(f.posts.get(id)?.scheduledAt,iso)
  assert.equal(f.writes.length,0)
  f.mode.scheduledSeconds = seconds
  f.mode.published = false
  const approval = fields(preview,"publish")
  const sent = await f.request(f.path,approval)
  assert.equal(sent.status,303)
  assert.match(sent.headers.get("location")!,/tab=results&notice=scheduled/)
  assert.equal(f.posts.get(id)?.status,"scheduled")
  assert.equal(f.posts.get(id)?.postId,f.postId)
  assert.equal(f.posts.get(id)?.result,null)
  const body = await f.writes[0]!.formData()
  assert.equal(body.get("published"),"false")
  assert.equal(body.get("scheduled_publish_time"),String(seconds))
  await f.request(f.path,approval)
  const refresh = fields(await f.html(sent.headers.get("location")!),"refresh")
  const pending = await f.request(f.path,refresh)
  assert.match(pending.headers.get("location")!,/notice=pending/)
  f.mode.scheduledSeconds += 60
  const changed = await f.request(f.path,refresh)
  assert.match(changed.headers.get("location")!,/notice=checktime/)
  assert.equal(f.posts.get(id)?.status,"scheduled")
  assert.equal(f.posts.get(id)?.scheduledAt,iso)
  assert.equal(f.calls.filter(r=>r.url.includes("/insights")).length,0)
  f.mode.published = true
  await f.request(f.path,refresh)
  assert.equal(f.posts.get(id)?.status,"published")
  assert.equal(f.posts.get(id)?.result?.views,23)
  assert.equal(f.writes.length,1)
})

test("a stale photo schedule cannot be claimed or converted into an immediate publication", async t => {
  const f = fixture()
  await f.connect()
  const asset = randomUUID()
  f.library.set(asset,await sampleVisual())
  const {schedule,seconds} = localTime(20)
  const form = await f.compose()
  form.set("message","დაგეგმილი ფოტო")
  form.set("asset",asset)
  form.set("schedule",schedule)
  const {id,preview,url} = await f.save(form)
  const approve = fields(preview,"publish")
  t.mock.method(Date,"now",()=>seconds*1000-60000)
  assert.equal(load(await f.html(url))('button[value="publish"]').length,0)
  await f.request(f.path,approve)
  assert.equal(f.posts.get(id)?.status,"draft")
  assert.equal(f.writes.length,0)
})

test("invalid or incomplete media and schedule inputs cannot silently become plain immediate posts", async () => {
  const f = fixture()
  await f.connect()
  const asset = randomUUID()
  f.library.set(asset,await sampleVisual())
  for (const overrides of [
    {title1:""}, {link1:"https://unda.pro.example.org/"}, {asset1:""}, {asset1:randomUUID()},
    {title4:"გეგმა",link4:"https://unda.pro/",asset4:asset}, {asset}, {title1:"ა".repeat(71)}
  ]) {
    const body = await carouselForm(f,asset)
    for(const [name,value] of Object.entries(overrides))body.set(name,value)
    assert.equal((await f.request(f.path,body)).status,400,JSON.stringify(overrides))
  }
  for(const schedule of [localTime(4).schedule,localTime(31*1440).schedule,"2027-02-30T10:00",localTime(40).iso]) {
    const body = await f.compose()
    body.set("message","შეამოწმე")
    body.set("schedule",schedule)
    assert.equal((await f.request(f.path,body)).status,400,schedule)
  }
  assert.equal(f.posts.size,0)
  assert.equal(f.draftVisuals.size,0)
  assert.equal(f.writes.length,0)
})

test("reviewers cannot request owner library media, carousels or scheduling by forging form fields", async () => {
  const f = fixture(true)
  await f.connect()
  const asset = randomUUID()
  f.library.set(asset,await sampleVisual())
  const screen = load(await f.html(f.path+"?tab=posts"))
  assert.equal(screen('[name="asset"],[name="schedule"],a[href*="format=carousel"]').length,0)
  for(const [key,value] of [["asset",asset],["schedule",localTime(90).schedule],["format","carousel"]] as const) {
    const body = await f.compose()
    body.set("message","Not authorized")
    body.set(key,value)
    assert.equal((await f.request(f.path,body)).status,400,key)
  }
  assert.deepEqual(f.reads,[])
  assert.equal(f.posts.size,0)
  assert.equal(f.writes.length,0)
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

async function storyForm(f:ReturnType<typeof fixture>) {
  const doc=await f.html(f.path+"?tab=posts&format=story")
  const form=new FormData()
  fields(doc,"draft").forEach((v,k)=>form.set(k,v))
  assert.equal(form.get("format"),"story")
  assert.equal(load(doc)("textarea[name=message],input[name=schedule]").length,0)
  return form
}

test("Story: private vertical preview, explicit consent, exactly one public Story, no feed, isolated refresh", async()=>{
  const f=fixture()
  await f.connect()
  f.deps.seed=async()=>{throw new Error("Story has no seed")}
  const asset=randomUUID()
  f.library.set(asset,await sampleVisual())
  const body=await storyForm(f)
  body.set("asset",asset)
  const {preview,id}=await f.save(body)
  assert.equal(f.posts.get(id)?.story,true)
  assert.equal(f.posts.get(id)?.message,"")
  assert.deepEqual(f.draftVisuals.get(id),[asset])
  f.library.clear()
  const img=await f.request(f.path+"?photo="+id)
  assert.match(img.headers.get("cache-control")??"",/no-store/)
  const bytes=Buffer.from(await img.arrayBuffer())
  const meta=await sharp(bytes).metadata()
  assert.deepEqual([meta.width,meta.height,meta.format,meta.exif],[1080,1920,"jpeg",undefined])
  const edit=await f.edit(id)
  const kept=await f.save(edit)
  assert.deepEqual(Buffer.from(f.images.get(kept.id)!.bytes),bytes)
  assert.deepEqual(f.draftVisuals.get(kept.id),[])
  edit.delete("format")
  edit.set("message","not a story")
  assert.equal((await f.request(f.path,edit)).status,409)
  const confirm=fields(preview,"publish")
  assert.equal((await f.request(f.path,confirm)).status,403)
  confirm.set("confirmStory","1")
  confirm.set("message","do not change")
  assert.equal((await f.request(f.path,confirm)).status,403)
  confirm.delete("message")
  f.deps.canPublish=false
  assert.equal((await f.request(f.path,confirm)).status,403)
  assert.equal(f.writes.length,0)
  f.deps.canPublish=true
  const sent=await Promise.all([f.request(f.path,confirm),f.request(f.path,confirm)])
  assert.equal(sent.filter(r=>r.headers.get("location")?.includes("notice=storyPublished")).length,1)
  assert.deepEqual(f.writes.map(r=>new URL(r.url).pathname),["/v27.0/123/photos","/v27.0/123/photo_stories"])
  const media=await f.writes[0]!.formData()
  assert.equal(media.get("published"),"false")
  assert.deepEqual(Buffer.from(await (media.get("source") as File).arrayBuffer()),bytes)
  assert.equal(new URLSearchParams(await f.writes[1]!.text()).get("photo_id"),"770")
  const post=f.posts.get(id)!
  assert.equal(post.status,"published")
  assert.equal(post.postId,f.postId)
  assert.equal(post.result?.views,null)
  const results=await f.html(f.path+"?tab=results")
  assert.match(results,/facebook.com\/stories\/123\/UzpfSVNDOjc4OQ==\//)
  assert.doesNotMatch(results,/facebook.com\/123\/posts/)
  assert.match(results,/business\.facebook\.com\/latest\/insights\/object_insights\/\?asset_id=123&amp;content_id=789/)
  const checked=await f.request(f.path,fields(results,"refresh"))
  assert.equal(checked.status,303)
  assert.match(checked.headers.get("location")??"",/storyChecked/)
  assert.equal(post.result?.views,null)
  assert.equal(f.writes.length,2)
})

test("Story: no cross-scope gallery access, caption, scheduling, carousel or missing photo",async()=>{
  for(const review of [true,false]){
    const f=fixture(review)
    await f.connect()
    f.deps.canPublish=review
    const denied=await f.compose()
    denied.set("format","story")
    denied.set("asset",randomUUID())
    assert.equal((await f.request(f.path,denied)).status,403)
    assert.deepEqual(f.reads,[])
    assert.equal(f.posts.size,0)
  }
  const f=fixture()
  await f.connect()
  const body=await storyForm(f)
  assert.equal((await f.request(f.path,body)).status,400)
  const png=await sampleVisual("png")
  body.set("photo",new Blob([png.bytes],{type:png.mime}),"test.png")
  for (const key of ["message","schedule","title1","photo2","asset","confirmStory"]){
    body.set(key,"1")
    assert.equal((await f.request(f.path,body)).status,400,key)
    body.delete(key)
  }
  assert.equal(f.posts.size,0)
  assert.equal(f.writes.length,0)
})

test("Story: native 9:16 upload with lost final receipt is never retried or sent to feed",async()=>{
  const f=fixture()
  await f.connect()
  const input=await storyForm(f)
  const image=await sharp({create:{width:270,height:480,channels:3,background:"#99aabb"}}).jpeg().toBuffer()
  input.set("photo",new Blob([new Uint8Array(image)],{type:"image/jpeg"}),"portrait.jpg")
  const {id,preview}=await f.save(input)
  const confirm=fields(preview,"publish")
  confirm.set("confirmStory","1")
  f.mode.failure="lostStory"
  assert.match((await f.request(f.path,confirm)).headers.get("location")??"",/storyUncertain/)
  assert.equal(f.posts.get(id)?.status,"unknown")
  assert.equal((await f.request(f.path,confirm)).status,409)
  assert.equal(f.writes.length,2)
  assert.ok(f.writes.every(r=>!r.url.includes("/feed")))
})

test("Story: explicit rejection keeps the Story form and never substitutes a feed post",async()=>{
  const f=fixture()
  await f.connect()
  const body=await storyForm(f)
  const asset=randomUUID()
  f.library.set(asset,await sampleVisual())
  body.set("asset",asset)
  const {id,preview}=await f.save(body)
  const confirm=fields(preview,"publish")
  confirm.set("confirmStory","1")
  f.mode.failure="storyDenied"
  const location=(await f.request(f.path,confirm)).headers.get("location")
  assert.equal(location,origin+f.path+"?tab=posts&format=story&notice=storyRejected")
  const doc=load(await f.html(location))
  assert.match(doc("[role=alert]").text(),/ვერ გამოქვეყნდა/)
  assert.equal(doc("input[name=format]").val(),"story")
  assert.equal(f.posts.get(id)?.status,"rejected")
  assert.equal((await f.request(f.path,confirm)).status,409)
  assert.equal(f.writes.length,2)
})

test("the primary route can choose a released Page with an empty exclusion list and still requires proof",async()=>{
  for(const tamper of [false,true]){
    const f=fixture(false,undefined,true)
    const {choice}=await f.select()
    const selected=fields(choice,"select")
    assert.ok(selected.get("pageProof"))
    if(tamper)selected.delete("pageProof")
    assert.equal((await f.request(f.path,selected)).status,tamper?409:303)
    assert.equal((await f.store.connection(f.scope))?.page.id,tamper?undefined:f.page.id)
    assert.equal(f.writes.length,0)
  }
})

test("occupied destinations get a distinct message and cannot be taken during confirmation",async()=>{
  const f=fixture(false,"another",true)
  const {choice}=await f.select()
  f.deps.excluded.push({businessId:f.page.businessId,pageId:f.page.id})
  assert.equal((await f.request(f.path,fields(choice,"select"))).status,409)
  const cb=await f.request(await f.start())
  const res=await f.request(cb.headers.get("location")!)
  assert.equal(res.status,409)
  const html=await res.text()
  assert.match(html,/უკვე დაკავშირებულია/)
  assert.equal(load(html)('[name="pageId"],[name="pageProof"],.page-choice').length,0)
  assert.ok(!html.includes(f.page.businessName))
  assert.equal(await f.store.connection(f.scope),null)
  assert.equal(f.writes.length,0)
})

test("a different Page on the primary route does not gain verified domain card access",async()=>{
  const f=fixture()
  Object.assign(f.deps,{allowCards:false})
  await f.connect()
  assert.doesNotMatch(await f.html(f.tab+"posts"),/format=carousel/)
  assert.equal((await f.request(f.tab+"posts&format=carousel")).status,404)
  const form=await f.compose()
  form.set("format","carousel")
  assert.equal((await f.request(f.path,form)).status,403)
})

test("a new member on a shared portfolio still confirms an eligible Page with a server-issued proof",async()=>{
  for(const tamper of [false,true]){
    const f=fixture(false,"new:brand",true)
    f.deps.excluded.push({businessId:f.page.businessId,pageId:"76543"})
    const csrf=studioProof(f.scope,f.deps.key,"facebook","","connections")
    const start=await f.request(f.path,new URLSearchParams({action:"connections",csrf}))
    assert.equal(start.status,200)
    const login=new URL((await start.json()).url)
    const res=await f.request(callback+"?code="+code+"&state="+login.searchParams.get("state"))
    const screen=await f.html(res.headers.get("location")!)
    assert.equal(await f.store.connection(f.scope),null)
    const selection=fields(screen,"select")
    assert.ok(selection.get("pageProof"))
    if(tamper)selection.delete("pageProof")
    const done=await f.request(f.path,selection)
    assert.equal(done.status,tamper?409:303)
    assert.equal((await f.store.connection(f.scope))?.page.id,tamper?undefined:f.page.id)
    assert.equal(f.writes.length,0)
  }
})

test("Connections opens Meta directly and keeps the branded confirmation, cancellation and management screens",async()=>{
  for(const next of ["deny","cancel","select"]){
    const f=fixture(false,next==="deny"?undefined:"connected:brand")
    const proof=studioProof(f.scope,f.deps.key,"facebook",f.page.id,"connections")
    const body=(csrf=proof,action="connections")=>new URLSearchParams({action,csrf})
    assert.equal((await f.request(f.path,body(),"https://outside.test")).status,403)
    assert.equal((await f.request(f.path,body(proof,"studio"))).status,403)
    assert.equal((await f.request(f.path,body(proof,"publish"))).status,403)
    assert.equal((await f.request(f.path,body(studioProof(f.scope,f.deps.key,"facebook",f.page.id)))).status,403)
    for(const delta of [{sessionId:"another"},{brandId:"another"},{ownerId:"another"}]){
      const foreign=studioProof({...f.scope,...delta},f.deps.key,"facebook",f.page.id,"connections")
      assert.equal((await f.request(f.path,body(foreign))).status,403)
    }
    f.deps.canPublish=false
    assert.equal((await f.request(f.path,body())).status,403)
    f.deps.canPublish=true
    const start=await f.request(f.path,body())
    assert.equal(start.status,200)
    assert.match(start.headers.get("cache-control")!,/no-store/)
    const login=new URL((await start.json()).url)
    assert.equal(login.origin,"https://www.facebook.com")
    assert.equal(login.searchParams.get("redirect_uri"),origin+callback)
    const cb=callback+"?state="+login.searchParams.get("state")+(next==="deny"?"&error=access_denied":"&code="+code)
    const result=await f.request(cb)
    assert.equal(await f.store.connection(f.scope),null)
    if(next==="deny"){assert.match(result.headers.get("location")!,/notice=cancelled/);continue}
    const choice=await f.html(result.headers.get("location")!)
    assert.match(choice,/დავაკავშიროთ ეს გვერდი/)
    assert.doesNotMatch(choice,/კვლევაზე დაბრუნება/)
    const done=await f.request(f.path,fields(choice,next))
    assert.equal(done.status,303)
    assert.equal((await f.store.connection(f.scope))?.page.id,next==="select"?f.page.id:undefined)
    if(next==="select"){
      assert.match(await f.html(done.headers.get("location")!),/გვერდი დაკავშირებულია/)
      assert.equal((await f.request(f.path,body())).status,403)
    }
    assert.equal(f.writes.length,0)
  }
  const r=fixture(true)
  const csrf=studioProof(r.scope,r.deps.key,"facebook",r.deps.assets.pageId,"connections")
  assert.equal((await r.request(r.path,new URLSearchParams({action:"connections",csrf}))).status,403)
})

test("paid research opens Facebook directly, requires page confirmation and returns to the same study",async()=>{
  for(const next of ["cancel","select","deny"]){
    const f=fixture(false,"study:page")
    const {ownerId,brandId,sessionId}=f.scope
    const pilot={ownerId,brandId,key:f.deps.key,pageId:f.page.id,graph:{
      appId:"112",appSecret,configId:"664",businessId:f.page.businessId,version:"v27.0",redirectUri:origin+callback}}
    const {facebook:{url,csrf}}=studioMeta(pilot,sessionId)
    assert.equal(url,f.path)
    const body=(proof=csrf)=>new URLSearchParams({action:"studio",csrf:proof})
    assert.equal((await f.request(url,body(),"https://other.test")).status,403)
    assert.equal((await f.request(url,body(studioMeta(pilot,"another").facebook.csrf))).status,403)
    assert.equal((await f.request(url,body(studioMeta({...pilot,brandId:"sibling"},sessionId).facebook.csrf))).status,403)
    assert.equal((await f.request(url,new URLSearchParams({action:"start",csrf}))).status,403)
    assert.equal(f.calls.length,0)
    const res=await f.request(url,body())
    assert.equal(res.status,200)
    assert.match(res.headers.get("cache-control")??"",/no-store/)
    const login=new URL((await res.json()).url)
    assert.equal(login.origin,"https://www.facebook.com")
    assert.equal(login.searchParams.get("redirect_uri"),origin+callback)
    const result=await f.request(callback+"?state="+login.searchParams.get("state")+
      (next==="deny"?"&error=access_denied":"&code="+code))
    assert.equal(await f.store.connection(f.scope),null)
    const back=origin+"/cabinet?tab=brand&connection="
    if(next==="deny"){
      assert.equal(result.headers.get("location"),back+"cancelled")
      continue
    }
    const choice=await f.html(result.headers.get("location")!)
    assert.match(choice,/კვლევაზე დაბრუნება/)
    assert.doesNotMatch(choice,/პოსტის მომზადება/)
    assert.equal(await f.store.connection(f.scope),null)
    const done=await f.request(url,fields(choice,next))
    assert.equal(done.status,303)
    assert.equal(done.headers.get("location"),back+(next==="cancel"?"cancelled":"connected"))
    assert.equal((await f.store.connection(f.scope))?.page.id,next==="select"?f.page.id:undefined)
    assert.equal(f.writes.length,0)
  }
})
