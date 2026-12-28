import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { InstagramError, type InstagramAccount, type InstagramInput, type InstagramStatus } from "../src/infrastructure/meta/instagram"
import { FacebookError } from "../src/infrastructure/meta/facebook"
import type { FacebookReelStatus } from "../src/infrastructure/meta/facebook-reel"
import type { Job } from "../src/infrastructure/postgres/channel-store"
import { channelAction, type ChannelDeps } from "../src/infrastructure/web/channel-actions"

const page = { id:"111", name:"Example", businessId:"123", businessName:"Owner" }
const account: InstagramAccount = { pageId:page.id, id:"222", username:"sample_brand", accountType:"BUSINESS" }
const reelURL = "https://www.facebook.com/reel/889/"
const views = { permalink:"https://www.instagram.com/p/sample/", likes:0, comments:null, shares:2, views:12, reach:10, saved:1 }
const movie = Buffer.from("original private movie")

function fixture(channel:Job["channel"]="instagram", kind:Job["kind"]="reel") {
  const now = new Date()
  const row: Job = {
    id:randomUUID(), channel, kind, destination_id:channel==="instagram"?account.id:page.id, label:"Example",
    caption:kind.includes("story")?"":"ორი ჭიქა", state:"draft", created_at:now, updated_at:now, approved_at:null,
    source_reel:kind==="reel"||kind==="video_story"?randomUUID():null,
    container_id:null, media_id:null, permalink:null, measured_at:null, results:null,
  }
  const files = ["a","b","c"].slice(0,kind==="carousel"?3:1).map((key,slot)=>({
    slot, link_key:key.repeat(43), child_id:null as string|null,
  }))
  const trace:string[] = []
  const sent:InstagramInput[] = []
  const published:string[] = []
  const statuses = new Map<string,InstagramStatus>()
  const measured:object[] = []
  const reel:FacebookReelStatus = { state:"processing", url:null }
  const d:ChannelDeps = {
    fb:{page,token:"facebook-test"}, ig:{account:{...account},token:"instagram-test"}, sharing:true,
    db:{
      async file(id,slot){ return id===row.id&&slot===0?{mime:"video/mp4", bytes:movie}:null },
      async files(id){ return id===row.id?structuredClone(files):[] },
      async child(id,slot,child){
        assert.equal(id,row.id)
        assert.equal(row.state,"preparing")
        assert.equal(files[slot]!.child_id,null)
        files[slot]!.child_id = child
      },
      // Same compare-and-set boundary as the scoped store. Each caller sees a
      // snapshot of the job, including duplicate requests racing for a claim.
      async move(id,from,to,changes){
        if(id!==row.id||row.state!==from)return false
        if(from==="waiting"&&to==="preparing"&&row.container_id)return false
        trace.push(from+"->"+to)
        Object.assign(row,changes,{state:to})
        return true
      },
      async measure(id,results){
        assert.equal(row.state,"published")
        assert.equal(id,row.id)
        measured.push(results)
      },
    },
    graph:{async identity(token,destination){
      assert.equal(token,"facebook-test")
      assert.deepEqual(destination,page)
      trace.push("fb.identity")
    }},
    facebook:{
      async start(token,pageId){
        assert.deepEqual([token,pageId,row.state],["facebook-test",page.id,"preparing"])
        trace.push("fb.start")
        return {id:"889"}
      },
      async upload(token,id,bytes){
        assert.deepEqual([token,id,row.media_id,row.state],["facebook-test","889","889","publishing"])
        assert.deepEqual(bytes,movie)
        trace.push("fb.upload")
      },
      async finish(token,pageId,id,caption){
        assert.deepEqual([token,pageId,id,caption,row.state],["facebook-test",page.id,"889",row.caption,"publishing"])
        published.push(id)
        trace.push("fb.finish")
      },
      async status(token,id,pageId){
        assert.deepEqual([token,id,pageId],["facebook-test","889",page.id])
        trace.push("fb.status")
        return {...reel}
      },
    },
    instagram:{
      async grant(){ throw Error("unexpected OAuth") },
      async identity(token,pageId,username,id){
        assert.deepEqual([token,pageId,username,id],["instagram-test",page.id,account.username,account.id])
        trace.push("ig.identity")
        return account
      },
      async create(token,destination,media){
        assert.deepEqual([token,destination.id,row.state],["instagram-test",account.id,"preparing"])
        sent.push(media)
        return String(400+sent.length)
      },
      async status(token,id){
        assert.equal(token,"instagram-test")
        trace.push("ig.status:"+id)
        return statuses.get(id)??"IN_PROGRESS"
      },
      async publish(token,destination,id){
        assert.deepEqual([token,destination.id,id,row.state],["instagram-test",account.id,row.container_id,"publishing"])
        published.push(id)
        return "551"
      },
      async results(token,destination,id){
        assert.deepEqual([token,destination.id,id],["instagram-test",account.id,"551"])
        return views
      },
    },
  }
  const run = (action:Parameters<typeof channelAction>[2],snapshot:Job={...row}) => channelAction(d,snapshot,action)
  return {d,row,files,trace,sent,published,statuses,measured,reel,run}
}

test("mismatched destinations, unlinked profiles and foreign job IDs cannot initiate any write",async()=>{
  for(const channel of ["facebook","instagram"] as const){
    const f=fixture(channel)
    for(const action of ["approve","refresh","publish"] as const)
      assert.equal(await f.run(action,{...f.row,destination_id:"999"}),"unavailable")
    assert.equal(f.trace.length,0)
    await f.run("approve",{...f.row,id:randomUUID()})
    if(channel==="instagram"){
      f.d.ig!.account.pageId="999"
      assert.equal(await f.run("approve"),"unavailable")
      f.d.ig=null
      assert.equal(await f.run("approve"),"unavailable")
    }
    assert.equal(f.row.state,"draft")
    assert.deepEqual(f.sent,[])
    assert.deepEqual(f.published,[])
    assert.ok(!f.trace.includes("fb.start"))
  }
})

test("concurrent Instagram approvals prepare a single container, refresh never publishes and explicit publish is single-use",async()=>{
  const f=fixture()
  const draft={...f.row}
  assert.deepEqual((await Promise.all([f.run("approve"),f.run("approve")])).sort(),["busy","pending"])
  assert.equal(await f.run("approve",draft),"busy")
  assert.deepEqual(f.sent,[{kind:"reel",url:"https://app.unda.pro/api/meta/media/"+"a".repeat(43),caption:f.row.caption,aiGenerated:true}])
  assert.equal(f.row.container_id,"401")
  assert.equal(await f.run("publish"),"pending")
  f.statuses.set("401","FINISHED")
  assert.equal(await f.run("refresh"),"ready")
  assert.equal(await f.run("refresh"),"ready")
  assert.deepEqual(f.published,[])
  const approved={...f.row}
  assert.deepEqual((await Promise.all([f.run("publish"),f.run("publish")])).sort(),["busy","published"])
  assert.equal(await f.run("publish",approved),"busy")
  assert.equal(f.row.media_id,"551")
  assert.equal(f.row.state,"published")
  f.d.sharing=false
  assert.equal(await f.run("refresh"),"measured")
  assert.deepEqual(f.measured,[views])
  assert.deepEqual(f.published,["401"])
})

test("Instagram media sharing is explicit and only a verified Business account can share Stories",async()=>{
  for(const kind of ["image","story","video_story"] as const){
    const f=fixture("instagram",kind)
    f.d.sharing=false
    assert.equal(await f.run("approve"),"disabled")
    f.d.sharing=true
    if(kind!=="image"){
      for(const accountType of ["MEDIA_CREATOR","UNKNOWN"] as const){
        f.d.ig!.account.accountType=accountType
        assert.equal(await f.run("approve"),"disabled")
      }
      f.d.ig!.account.accountType="BUSINESS"
    }
    assert.deepEqual(f.sent,[])
    assert.equal(await f.run("approve"),"pending")
    const media={url:"https://app.unda.pro/api/meta/media/"+f.files[0]!.link_key,aiGenerated:true}
    assert.deepEqual(f.sent,[kind==="image"?{...media,kind,caption:f.row.caption}:{...media,kind:"story",video:kind==="video_story"}])
    f.statuses.set("401","FINISHED")
    f.d.sharing=false
    assert.equal(await f.run("publish"),"disabled")
    assert.deepEqual(f.published,[])
  }
})

test("carousel refresh builds one ordered parent only after every child is ready, never publishes it",async()=>{
  const f=fixture("instagram","carousel")
  assert.equal(await f.run("approve"),"pending")
  assert.deepEqual(f.sent,f.files.map(file=>({kind:"child",url:"https://app.unda.pro/api/meta/media/"+file.link_key})))
  assert.deepEqual(f.files.map(file=>file.child_id),["401","402","403"])
  f.statuses.set("403","FINISHED").set("401","FINISHED")
  assert.equal(await f.run("refresh"),"pending")
  assert.equal(await f.run("publish"),"unavailable")
  assert.equal(f.row.container_id,null)
  f.statuses.set("402","FINISHED")
  const children={...f.row}
  assert.deepEqual((await Promise.all([f.run("refresh"),f.run("refresh")])).sort(),["busy","pending"])
  assert.equal(await f.run("refresh",children),"busy")
  assert.equal(f.sent.length,4)
  assert.deepEqual(f.sent[3],{kind:"carousel",caption:f.row.caption,children:["401","402","403"],aiGenerated:true})
  assert.equal(f.row.container_id,"404")
  f.statuses.set("404","FINISHED")
  assert.equal(await f.run("refresh"),"ready")
  assert.deepEqual(f.published,[])
  assert.equal(await f.run("publish"),"published")
  assert.deepEqual(f.published,["404"])
})

test("terminal Instagram containers and ambiguous receipts are never re-published",async()=>{
  for(const status of ["ERROR","EXPIRED","PUBLISHED"] as const){
    const f=fixture()
    await f.run("approve")
    f.statuses.set("401",status)
    assert.equal(await f.run("refresh"),status==="PUBLISHED"?"unknown":"failed")
    assert.equal(await f.run("publish"),"busy")
    assert.deepEqual(f.published,[])
  }
  for(const kind of ["denied","unknown"] as const){
    const f=fixture()
    await f.run("approve")
    f.statuses.set("401","FINISHED")
    f.d.instagram.publish=async(_token,_account,id)=>{f.published.push(id);throw new InstagramError(kind)}
    assert.equal(await f.run("publish"),kind==="denied"?"failed":"unknown")
    assert.equal(await f.run("refresh"),"busy")
    assert.equal(await f.run("publish"),"busy")
    assert.deepEqual(f.published,["401"])
  }
})

test("Facebook Reel claims once before uploading and verifies identity again before finishing",async()=>{
  const f=fixture("facebook")
  f.d.sharing=false // Native Facebook upload does not expose a media link.
  const draft={...f.row}
  assert.equal(await f.run("publish"),"unavailable")
  assert.equal(await f.run("approve"),"pending")
  assert.deepEqual(f.trace,["fb.identity","draft->preparing","fb.start","preparing->publishing","fb.upload",
    "fb.identity","fb.finish","publishing->processing"])
  assert.equal(await f.run("approve",draft),"busy")
  assert.equal(await f.run("refresh"),"pending")
  assert.equal(f.row.permalink,null)
  f.reel.state="published"
  f.reel.url=reelURL
  assert.equal(await f.run("refresh"),"published")
  assert.equal(f.row.permalink,reelURL)
  assert.equal(f.row.state,"published")
  assert.deepEqual(f.published,["889"])
  assert.equal(f.trace.filter(event=>event==="fb.start").length,1)
})

test("Facebook Reel never sends twice on concurrent approval or a lost finish response",async()=>{
  for(const kind of ["denied","unknown"] as const){
    const f=fixture("facebook")
    f.d.facebook.finish=async(_token,_page,id)=>{f.published.push(id);throw new FacebookError(kind)}
    const expected=kind==="denied"?"failed":"unknown"
    assert.deepEqual((await Promise.all([f.run("approve"),f.run("approve")])).sort(),["busy",expected])
    assert.equal(f.row.state,expected)
    assert.equal(await f.run("approve"),"busy")
    if(kind==="unknown"){
      assert.equal(await f.run("refresh"),"pending")
      f.reel.state="published"
      f.reel.url=reelURL
      assert.equal(await f.run("refresh"),"published")
    }
    assert.deepEqual(f.published,["889"])
  }
})

test("only published Facebook Reels can be measured, missing grants leave prior measurements untouched",async()=>{
  const f=fixture("facebook")
  const totals={views:18,reach:null,comments:0,shares:3,reactions:5}
  let reads=0
  f.d.facebook.metrics=async(token,id,pageId)=>{
    assert.deepEqual([token,id,pageId],["facebook-test","889",page.id])
    reads++
    return reads===1?totals:null
  }
  await f.run("approve")
  assert.equal(await f.run("refresh"),"pending")
  f.reel.state="published"
  f.reel.url=reelURL
  assert.equal(await f.run("refresh"),"published")
  assert.equal(reads,0)
  assert.equal(await f.run("refresh"),"measured")
  assert.equal(await f.run("refresh"),"unavailable")
  assert.equal(f.row.state,"published")
  assert.deepEqual(f.measured,[totals])
  assert.deepEqual(f.published,["889"])
})

test("Facebook Reel rejects the wrong media type and does not finish after a failed upload or changed page",async()=>{
  const invalid=fixture("facebook")
  invalid.d.db.file=async()=>({bytes:movie,mime:"image/jpeg"})
  assert.equal(await invalid.run("approve"),"unavailable")
  assert.equal(invalid.row.state,"draft")
  assert.equal(await fixture("facebook","story").run("approve"),"unavailable")
  for(const problem of ["upload","identity"]){
    const f=fixture("facebook")
    if(problem==="upload")f.d.facebook.upload=async()=>{throw Error("network unavailable")}
    else f.d.graph.identity=async()=>{if(f.row.media_id)throw new FacebookError("mismatch")}
    assert.equal(await f.run("approve"),"failed")
    assert.equal(f.row.state,"failed")
    assert.deepEqual(f.published,[])
  }
})

test("original videos preserve their declared provenance on every upload destination",async()=>{
  for(const generated of [true,false]){
    for(const kind of ["reel","video_story"] as const){
      const f=fixture("instagram",kind)
      Object.assign(f.row,{source_reel:null,source_video:randomUUID(),schedule_revision:randomUUID(),ai_generated:generated})
      assert.equal(await f.run("approve"),"pending")
      assert.deepEqual(f.sent,[{url:"https://app.unda.pro/api/meta/media/"+"a".repeat(43),aiGenerated:generated,
        ...(kind==="reel"?{kind,caption:f.row.caption}:{kind:"story",video:true})}])
      assert.equal(f.published.length,0)
    }
    const fb=fixture("facebook")
    Object.assign(fb.row,{source_reel:null,source_video:randomUUID(),schedule_revision:randomUUID(),ai_generated:generated})
    fb.d.facebook.upload=async(_token,_id,data,original)=>{
      assert.equal(original,true)
      assert.deepEqual(data,movie)
    }
    fb.d.facebook.finish=async(_token,_page,id,_caption,ai)=>{
      assert.equal(ai,generated)
      fb.published.push(id)
    }
    assert.equal(await fb.run("approve"),"pending")
    assert.deepEqual(fb.published,["889"])
  }
})
