import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { FacebookError } from "../src/infrastructure/meta/facebook"
import { facebookReelProvider } from "../src/infrastructure/meta/facebook-reel"

const page = "129", id = "9944274738382007", version = "v27.0"
const token = "private-page-token", secret = "private-app-secret"
const graph = "https://graph.facebook.com/v27.0/"
const base = "https://rupload.facebook.com/video-upload/"
const localURL = base + "v27.0/" + id
const accepted = { success: true }
const started = { video_id: id, upload_url: localURL }
const published = { video_status: "ready", uploading_phase: { status: "complete" },
  processing_phase: { status: "completed" }, publishing_phase: { status: "complete", publish_status: "published" } }

function fixture(...responses: unknown[]) {
  const calls: Request[] = []
  const provider = facebookReelProvider(version, async (url, init) => {
    calls.push(new Request(url, init))
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next ?? {})
  }, secret)
  return { provider, calls }
}
const fail = (kind: FacebookError["kind"]) => (e: unknown) => e instanceof FacebookError &&
  e.kind === kind && !String(e).includes(token) && !JSON.stringify(e).includes(secret) && !e.cause

const live = {id,from:{id:page},status:published}
const insight = (name:string,value:unknown) => ({data:[{id:id+"/video_insights/"+name+"/lifetime",name,period:"lifetime",values:[{value}]}]})
const denied = () => Response.json({error:{code:200,message:token}},{status:403})

test("published Reel metrics use only the verified video ID and lifetime aggregates, including measured zero",async()=>{
  const names=["fb_reels_total_plays","post_impressions_unique","post_video_likes_by_reaction_type","post_video_social_actions"]
  const {provider,calls}=fixture(live,insight(names[0]!,120),insight(names[1]!,94),
    insight(names[2]!,{REACTION_LIKE:2,REACTION_LOVE:1}),insight(names[3]!,{COMMENT:0,SHARE:3}))
  assert.deepEqual(await provider.metrics(token,id,page),{views:120,reach:94,reactions:3,comments:0,shares:3})
  assert.equal(calls.length,5)
  for(const [i,call] of calls.entries()){
    const url=new URL(call.url)
    assert.equal(call.method,"GET")
    assert.equal(call.redirect,"error")
    assert.equal(call.headers.get("authorization"),"Bearer "+token)
    assert.equal(url.origin+url.pathname,graph+id+(i?"/video_insights":""))
    assert.ok(!call.url.includes(token))
    if(i){
      assert.equal(url.searchParams.get("period"),"lifetime")
      assert.equal(url.searchParams.get("metric"),names[i-1])
    }
  }
})

test("Reel insights tolerate missing grants and malformed values without reporting fabricated zeroes",async()=>{
  const wrong=insight("fb_reels_total_plays",58)
  wrong.data[0]!.id="other/video_insights/fb_reels_total_plays/lifetime"
  const {provider,calls}=fixture(live,wrong,denied(),insight("post_video_likes_by_reaction_type",{REACTION_LOVE:1,total:1}),
    insight("post_video_social_actions",{COMMENT:-1,SHARE:0}),{id,from:{id:page},comments:{summary:{total_count:2}}})
  assert.deepEqual(await provider.metrics(token,id,page),{views:null,reach:null,reactions:null,comments:2,shares:0})
  assert.equal(calls.length,6)
  assert.equal(new URL(calls[5]!.url).searchParams.get("fields"),"id,from{id},comments.limit(0).summary(true)")
  const unavailable=fixture(live,denied(),denied(),denied(),denied(),denied())
  assert.equal(await unavailable.provider.metrics(token,id,page),null)
  assert.equal(unavailable.calls.length,6)
})

test("unpublished, mismatched and expired Reel credentials cannot produce measurements",async()=>{
  const bad=fixture()
  await assert.rejects(bad.provider.metrics(token,"11_22",page),fail("input"))
  await assert.rejects(bad.provider.metrics(token,id,""),fail("input"))
  assert.equal(bad.calls.length,0)
  const wrong=fixture({...live,from:{id:"777"}})
  await assert.rejects(wrong.provider.metrics(token,id,page),fail("mismatch"))
  assert.equal(wrong.calls.length,1)
  const pending=fixture({...live,status:{video_status:"processing"}})
  assert.equal(await pending.provider.metrics(token,id,page),null)
  assert.equal(pending.calls.length,1)
  const expired=fixture(live,Response.json({error:{code:190,message:token}},{status:400}),{},{},{})
  await assert.rejects(expired.provider.metrics(token,id,page),fail("expired"))
  const foreign=fixture(live,{},{},{},{},{id,from:{id:"999"},comments:{summary:{total_count:12}}})
  await assert.rejects(foreign.provider.metrics(token,id,page),fail("mismatch"))
})

// Small valid container for the same structural checks as a stored Omni clip.
function box(name: string, ...parts: Buffer[]) {
  const data = Buffer.concat([Buffer.alloc(8), ...parts])
  data.writeUInt32BE(data.length)
  data.write(name, 4)
  return data
}
function movie(width = 720) {
  const mvhd = Buffer.alloc(100), tkhd = Buffer.alloc(84)
  mvhd.writeUInt32BE(1000, 12)
  mvhd.writeUInt32BE(10_000, 16)
  tkhd.writeUInt32BE(width * 65536, 76)
  tkhd.writeUInt32BE(1280 * 65536, 80)
  const mdia = box("mdia", box("hdlr", Buffer.alloc(8), Buffer.from("vide")))
  return Buffer.concat([box("ftyp", Buffer.from("isom0000")), box("mdat", Buffer.alloc(32)),
    box("moov", box("mvhd", mvhd), box("trak", box("tkhd", tkhd), mdia))])
}

test("one Omni Reel sends exact private bytes to the official upload host, discloses AI and verifies publication", async () => {
  const {provider, calls} = fixture(started, accepted, accepted, {id, from:{id:page}, status:published,
    permalink_url:"https://invalid.test/" + token})
  const video = movie()
  const caption = "ჩემო კარგო ☕ & 🫖\n#ხელობა"
  assert.deepEqual(await provider.start(token,page), {id})
  await provider.upload(token,id,video)
  await provider.finish(token,page,id,caption)
  assert.equal(calls.length,3)
  assert.deepEqual(await provider.status(token,id,page),{state:"published",url:"https://www.facebook.com/reel/"+id+"/"})
  assert.deepEqual(calls.map(c=>c.method),["POST","POST","POST","GET"])
  for (const [i, request] of calls.entries()) {
    assert.equal(request.cache,"no-store")
    assert.equal(request.credentials,"omit")
    assert.equal(request.redirect,"error")
    assert.ok(!request.url.includes(token) && !request.url.includes(secret))
    if (i === 1) continue
    assert.equal(request.headers.get("authorization"),"Bearer " + token)
    const url = new URL(request.url)
    assert.equal(url.origin+url.pathname,graph+(i===3 ? id : page+"/video_reels"))
    assert.equal(url.searchParams.get("appsecret_proof"),createHmac("sha256",secret).update(token).digest("hex"))
    if (i===3) assert.equal(url.searchParams.get("fields"),"id,status,from{id}")
  }
  const form = async (request:Request) => Object.fromEntries(new URLSearchParams(await request.text()))
  assert.deepEqual(await form(calls[0]!),{upload_phase:"start"})
  const upload = calls[1]!
  assert.equal(upload.url,localURL)
  assert.equal(upload.headers.get("authorization"),"OAuth "+token)
  assert.equal(upload.headers.get("content-type"),"application/octet-stream")
  assert.equal(upload.headers.get("offset"),"0")
  assert.equal(upload.headers.get("file_size"),String(video.length))
  assert.deepEqual(Buffer.from(await upload.arrayBuffer()),video)
  assert.deepEqual(await form(calls[2]!),{upload_phase:"finish",video_id:id,video_state:"PUBLISHED",
    is_ai_generated:"true",description:caption})
})

test("no upload to targets containing arbitrary hosts, paths, versions, credentials or other video IDs",async()=>{
  for (const upload_url of [undefined, localURL+"?redirect=1",localURL+"#x",base+"v27.0/8",base+"v26.0/"+id,
    localURL.replace("facebook.com","facebook.com.example"),localURL.replace("https:","http:"),
    localURL.replace("rupload.","user@rupload."),localURL+"/../"+id]) {
    const {provider,calls} = fixture({video_id:id,upload_url})
    await assert.rejects(provider.start(token,page),fail("unknown"))
    assert.equal(calls.length,1)
  }
  const {provider,calls} = fixture({video_id:id,upload_url:base+id},accepted,accepted)
  assert.deepEqual(await provider.start(token,page),{id})
  await provider.upload(token,id,movie())
  assert.equal(calls[1]!.url,localURL)
  await provider.finish(token,page,id,"")
  assert.ok(!new URLSearchParams(await calls[2]!.text()).has("description"))
})

test("invalid input, control characters, unsupported media and malformed identifiers cannot issue requests",async()=>{
  const {provider,calls} = fixture()
  assert.throws(()=>facebookReelProvider("v27.0/../"),fail("configuration"))
  for (const bad of ["0","-1","1_2","1/2","12?x","1\n","123 ","9".repeat(33)]) {
    await assert.rejects(provider.start(token,bad),fail("input"))
    await assert.rejects(provider.upload(token,bad,movie()),fail("input"))
    await assert.rejects(provider.finish(token,bad,id,""),fail("input"))
    await assert.rejects(provider.finish(token,page,bad,""),fail("input"))
    await assert.rejects(provider.status(token,bad),fail("input"))
  }
  await assert.rejects(provider.start("bad\r\nheader",page),fail("input"))
  for (const text of ["\0","\uD800","ა".repeat(5001)]) await assert.rejects(provider.finish(token,page,id,text),fail("input"))
  for (const data of [Buffer.alloc(0),Buffer.alloc(512),movie(900)])
    await assert.rejects(provider.upload(token,id,data),fail("input"))
  assert.equal(calls.length,0)
})

test("status checks bind to the returned video and optional Page without treating upload, readiness or drafts as publication",async()=>{
  for (const status of [
    {video_status:"uploading"}, {video_status:"upload_complete"}, {video_status:"processing"},
    {video_status:"ready"}, {...published,publishing_phase:{status:"completed"}},
    {...published,publishing_phase:{status:"completed",publish_status:"draft"}},
    {...published,publishing_phase:{status:"completed",publish_status:"scheduled"}},
    {...published,processing_phase:{status:"in_progress"}},
  ]) {
    const {provider,calls} = fixture({status,id})
    assert.deepEqual(await provider.status(token,id),{state:"processing",url:null})
    assert.equal(new URL(calls[0]!.url).searchParams.get("fields"),"id,status")
    assert.equal(calls.length,1)
  }
  for (const entry of [{id:"3",from:{id:page}},{id,from:{id:"3"}},{id}]) {
    const {provider} = fixture({...entry,status:published})
    await assert.rejects(provider.status(token,id,page),fail("mismatch"))
  }
})

test("processing errors can be nested even before processing starts; conflicting publication evidence stays uncertain",async()=>{
  for(const status of [
    {video_status:"upload_failed"},{video_status:"expired"},{video_status:"error"},
    {video_status:"ready",publishing_phase:{status:"error"}},
    {video_status:"processing",processing_phase:{status:"not_started",error:{message:token}}},
    {video_status:"processing",uploading_phase:{errors:[secret]}},
    {video_status:"ready",publishing_phase:{publish_status:"error"}},
  ]) assert.deepEqual(await fixture({id,status}).provider.status(token,id),{state:"failed",url:null})
  for (const status of [null,{}, {video_status:"other"}, {...published,video_status:"error"}])
    await assert.rejects(fixture({id,status}).provider.status(token,id),fail("unavailable"))
})

test("writes are never retried or reported as denied on ambiguous errors, redirects or invalid receipts",async()=>{
  const error = (code:number,status:number) => Response.json({error:{code,message:token}},{status})
  for (const response of [
    new Error(token),new Response(secret,{status:302}),new Response("a".repeat(65537)),
    error(190,500),error(613,429),{success:false},{success:true,video_id:"2"},
    Response.json({error:{code:100,is_transient:true}},{status:400}),
    Response.json({...accepted,error:{code:100}},{status:400}),
  ]) {
    const {provider,calls} = fixture(response,accepted)
    await assert.rejects(provider.finish(token,page,id,""),fail("unknown"))
    assert.equal(calls.length,1)
  }
  await assert.rejects(fixture(error(200,403)).provider.finish(token,page,id,""),fail("denied"))
  await assert.rejects(fixture(error(190,400)).provider.status(token,id),fail("expired"))
  await assert.rejects(fixture(error(200,403)).provider.status(token,id),fail("permissions"))
  await assert.rejects(fixture(new Error(secret)).provider.upload(token,id,movie()),fail("unknown"))
  await assert.rejects(fixture(new Error(secret)).provider.status(token,id),fail("unavailable"))
})

test("normalized originals allow 3–60 seconds without relaxing Omni guards or forcing AI disclosure",async()=>{
  const {provider,calls}=fixture(accepted,accepted)
  const clip=(length:number)=>{
    const data=movie()
    data.writeUInt32BE(length,data.indexOf("mvhd")+20)
    return data
  }
  await assert.rejects(provider.upload(token,id,clip(20_000)),fail("input"))
  for(const ms of [2999,60001])await assert.rejects(provider.upload(token,id,clip(ms),true),fail("input"))
  await provider.upload(token,id,clip(20_000),true)
  await provider.finish(token,page,id,"სახელოსნო",false)
  assert.equal(calls.length,2)
  assert.ok(!new URLSearchParams(await calls[1]!.text()).has("is_ai_generated"))
})
