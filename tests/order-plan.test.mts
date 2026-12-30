import assert from "node:assert/strict"
import test from "node:test"
import sharp from "sharp"
import { applyCard } from "../src/application/weekly-planning/order-card"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import type { PostAsset, PostFormat, PostOutline, PostsPayload, PostVariant } from "../src/blueprints/social/weekly-planning/posts"
import type { Placement } from "../src/blueprints/social/weekly-planning/editorial"
import { orderPlan } from "../src/application/weekly-planning/order-plan"

const week="2026-12-28"
const run={week,brandId:"brand",payload:{basis:{payload:{understanding:{name:"ტესტი",positioning:"მიწასთან ახლოს",summary:"ტექნიკა",offers:[]}}}}} as unknown as PlanningRun
function setup(...formats:PostFormat[]) {
  const copies:PostsPayload["copies"]={}
  const posts=formats.map((format,i):PostOutline=>{
    const channel=i%2?"instagram":"facebook"
    const video=format==="reel"||format==="video"||format==="video_story"
    const story=format==="story"||format==="video_story"
    const frames=format==="carousel"?["გზა","ბილიკი"]:format==="text"?[]:["ბილიკი"]
    const variant:PostVariant={channel,caption:story?"":"რამდენი ადგილი დარჩა?",frames:format==="carousel"||format==="story"?
      frames.map(heading=>({heading,body:"აქ ჩაწერე __________"})):[],script:video?"რამდენი ადგილი დაგრჩა?":"",onScreenText:video?["გაზომე"]:[]}
    copies["p"+(i+1)]={variants:[variant]}
    return {format,channels:[{channel,reason:"შემოწმება"}],dayOffset:i%7,title:"ბილიკი",directionKey:"d1",why:"გაზომე ბილიკი",
      brief:{job:"გაზომე",takeaway:"სიგანე",points:[],mustNotSay:[]},creativeDirectionKey:"c"+(i+1),
      visual:{description:"სათბურის ორი რიგი",frames,kind:video?"video":format==="text"?"none":story||format==="carousel"?"slides":"photo",
        source:format==="text"?"none":"illustrative",aspectRatio:format==="text"?"none":video||story?"9:16":"4:5"}}
  })
  const payload:PostsPayload={outline:{summary:"",cadenceReason:"",channelReason:"",posts},copies,repairs:0,
    review:{summary:"",issues:[]},editorial:{active:["facebook","instagram"],videoPaused:false,briefs:{creative:"",channels:{}},first:{},replies:{},
      selections:{},scripts:{}}}
  const share=()=>posts.forEach((_,i)=>{payload.editorial!.selections!["c"+(i+1)]={sourceId:"opt-in",share:"საერთო მასალა"} as Placement})
  return {posts,payload,share}
}
const asset:PostAsset={id:"A",postKey:"p1",slot:0,name:"კადრი.webp",height:100,width:80}

test("the production quote is deterministic, side-effect free and includes film references and each card",()=>{
  const {payload}=setup("carousel","story","text","reel","video","video_story","image")
  const original=structuredClone(payload)
  const plan=orderPlan(run,payload,[],week)
  assert.deepEqual(plan.blocked,[])
  assert.equal(plan.count,7)
  assert.equal(plan.total,67)
  assert.equal(plan.total,plan.lines.reduce((n,l)=>n+l.credits,0))
  assert.equal(plan.work.length,10)
  assert.equal(new Set(plan.work.map(w=>w.id)).size,10)
  assert.deepEqual(plan,orderPlan(run,payload,[],week))
  assert.deepEqual(payload,original)
  for(const w of plan.work) {
    if(w.type==="image") {
      assert.ok(w.prompt.length<=4000)
      if(w.targets.some(t=>t.postKey==="p1")){
        assert.doesNotMatch(w.prompt,/აქ ჩაწერე __________/u)
        assert.equal(w.overlay?.body,"აქ ჩაწერე __________")
        assert.match(w.prompt,/No text/u)
      }
      continue
    }
    assert.equal(w.references.length,1)
    const ref=plan.work.find(row=>row.id===w.references[0])
    assert.ok(ref && ref.type==="image" && ref.aspectRatio==="9:16" && ref.targets.length===0)
    assert.equal(JSON.parse(w.concept).script,"რამდენი ადგილი დაგრჩა?")
    assert.deepEqual(JSON.parse(w.concept).onScreenText,["გაზომე"])
  }
})

test("an agreed common source only merges identical outputs. Channel captions can differ, visible lettering cannot",()=>{
  const {payload,share}=setup("carousel","carousel")
  assert.equal(orderPlan(run,payload,[],week).total,4)
  share()
  const second=payload.copies.p2!.variants[0]!
  second.caption="შეინახე ეს ჩანაწერი."
  const same=orderPlan(run,payload,[],week)
  assert.equal(same.total,2)
  assert.equal(same.reused,2)
  assert.deepEqual(same.work[1]!.targets,[{postKey:"p1",slot:1},{postKey:"p2",slot:1}])
  second.frames[0]!.heading="ზომა"
  assert.equal(orderPlan(run,payload,[],week).total,3)
  payload.editorial!.selections!.c2!.share=null
  assert.equal(orderPlan(run,payload,[],week).total,4)
})

test("one shared film has one reference and one charge until an author changes the script or treatment",()=>{
  const {payload,share}=setup("reel","reel")
  share()
  const common=orderPlan(run,payload,[],week)
  assert.equal(common.total,21)
  assert.equal(common.work.length,2)
  assert.equal(common.work[1]!.targets.length,2)
  payload.editorial!.scripts!.p2={script:"",onScreenText:[],treatment:"სხვა რაკურსი"}
  assert.equal(orderPlan(run,payload,[],week).total,42)
  delete payload.editorial!.scripts!.p2
  payload.copies.p2!.variants[0]!.script="ზომა ჩაიწერე."
  assert.equal(orderPlan(run,payload,[],week).total,42)
})

test("attached assets are not billed. No manufactured replacements for missing originals",()=>{
  const {posts,payload}=setup("carousel")
  const plan=orderPlan(run,payload,[asset],week)
  assert.equal(plan.total,1)
  assert.deepEqual(plan.attached,[{id:"A",postKey:"p1",slot:0}])
  posts[0]!.visual.source="client_original"
  for(const files of [[asset],[asset,{...asset,id:"B",slot:1,name:"AI-a1b2c3d4.webp"}],[asset,asset]]) {
    const blocked=orderPlan(run,payload,files,week)
    assert.ok(blocked.blocked.length)
    assert.equal(blocked.work.length,0)
  }
  const supplied=orderPlan(run,payload,[asset,{...asset,id:"B",slot:1}],week)
  assert.equal(supplied.total,0)
  assert.equal(supplied.attached.length,2)
  assert.equal(supplied.blocked.length,0)
})

test("late posts only move by proposal, within the same week, avoiding occupied or sensitive dates",()=>{
  const {posts,payload}=setup("image","carousel","image")
  posts[0]!.dayOffset=1
  const today="2026-12-30"
  const original=structuredClone(payload)
  const plan=orderPlan(run,payload,[],today)
  assert.equal(plan.moves.length,2)
  assert.equal(plan.moves[0]!.to,"2026-12-31")
  assert.equal(plan.moves[1]!.to,today)
  assert.deepEqual(payload,original)
  const declared=[{id:"mourning-test",title:"ტესტი",source:"https://example.org",start:today,end:"2026-12-31",regions:[]}]
  assert.ok(orderPlan(run,payload,[],today,declared).moves.every(m=>m.to>"2026-12-31"))
  payload.copies.p1!.variants[0]!.caption="მხოლოდ 29 დეკემბერს."
  const held=orderPlan(run,payload,[],today)
  assert.equal(held.blocked.length,1)
  assert.ok(held.moves.every(m=>m.postKey!=="p1"))
  assert.ok(orderPlan(run,payload,[],"2027-01-04").blocked.length)
})

test("unrenderable films and changed evidence requirements must not commission a reference",()=>{
  const {payload,posts}=setup("reel")
  const v=payload.copies.p1!.variants[0]!
  for(const script of ["ა".repeat(241),"English only"]) {
    v.script=script
    const plan=orderPlan(run,payload,[],week)
    assert.ok(plan.blocked.length)
    assert.equal(plan.work.length,0)
  }
  v.script=""
  assert.equal(orderPlan(run,payload,[],week).total,21)
  posts[0]!.visual.source="client_original"
  const plan=orderPlan(run,payload,[],week)
  assert.ok(plan.blocked.length)
  assert.equal(plan.work.length,0)
})

test("approved Georgian lettering renders over light art with intact dimensions, literal markup and original metering",async()=>{
  const width=1024,height=1280
  const content=await sharp({create:{width,height,channels:3,background:"white"}}).webp().toBuffer()
  const source={content,width,height,providerRequestId:"sample",providerAssetId:null,providerCostUsd:null,metadata:{meter:1}}
  const card=await applyCard(source,{heading:"რა გავზომო?",body:"<ზომა> & სიგანე\nზომა _______ სმ"})
  assert.equal(card.providerRequestId,source.providerRequestId)
  assert.equal(card.metadata.meter,1)
  const {data,info}=await sharp(card.content).greyscale().raw().toBuffer({resolveWithObject:true})
  assert.deepEqual([info.width,info.height],[width,height])
  assert.ok(data[2*width]!>235)
  const lower=data.subarray(Math.round(height*.8)*width)
  assert.ok(lower.some(value=>value>220))
  assert.ok(lower.some(value=>value<65))
  const long=await applyCard(source,{heading:"",body:"სიგანე ______ სმ. ".repeat(20)})
  assert.notDeepEqual(card.content,long.content)
  await assert.rejects(applyCard(source,{heading:"",body:"ა\n".repeat(28)}),/CARD_TEXT_OVERFLOW/u)
  await assert.rejects(applyCard(source,{heading:"",body:"ა".repeat(510)}),/INVALID_CARD_CONTENT/u)
  await assert.rejects(applyCard({...source,width:864},{heading:"",body:"სად?"}),/INVALID_CARD_DIMENSIONS/u)
})

test("timed cross-channel cuts retain exact dialogue and title time, cost one movie plus one opening frame",()=>{
  const {payload,share}=setup("reel","reel")
  share()
  const script=payload.copies.p1!.variants[0]!.script
  const cut={script,onScreenText:["გაზომე"],treatment:"კადრი იცვლება მოქმედების დროს.",
    segments:[{seconds:15,action:"ჩნდება რიგები",speech:""},{seconds:8,action:"მოძრაობა წყდება",speech:script}],
    titleTimes:[{start:19.5,end:23}]}
  payload.editorial!.scripts={p1:cut,p2:structuredClone(cut)}
  const plan=orderPlan(run,payload,[],week)
  assert.deepEqual(plan.blocked,[])
  assert.equal(plan.total,47)
  assert.equal(plan.reused,1)
  assert.deepEqual(plan.lines[0],{label:"რილსი · 23 წმ",credits:46,count:1})
  assert.equal(plan.work.length,2)
  const movie=plan.work[1]!
  assert.ok(movie.type==="movie")
  assert.deepEqual(JSON.parse(movie.concept).segments,cut.segments)
  assert.deepEqual(JSON.parse(movie.concept).titleTimes,cut.titleTimes)
  assert.equal(movie.targets.length,2)
  assert.ok(plan.work[0]!.type==="image")
  assert.doesNotMatch(plan.work[0]!.prompt,/10-second/)
  payload.editorial!.scripts!.p2!.segments![0]!.seconds=14
  payload.editorial!.scripts!.p2!.titleTimes![0]!.end=22
  assert.equal(orderPlan(run,payload,[],week).total,92)
})

test("the quote validates each cut before ordering any frame and rejects mismatched copy or times",()=>{
  const {payload}=setup("video")
  const variant=payload.copies.p1!.variants[0]!
  const cut={script:variant.script,onScreenText:variant.onScreenText,treatment:"კადრი.",
    segments:[{seconds:3,action:"სათბური",speech:variant.script}],titleTimes:[{start:0,end:2}]}
  payload.editorial!.scripts={p1:cut}
  for(const seconds of [3,7,10,12,15]){
    cut.segments[0]!.seconds=seconds
    assert.equal(orderPlan(run,payload,[],week).total,seconds*2+1)
  }
  for(const seconds of [2,3.5,16,23]){
    cut.segments[0]!.seconds=seconds
    assert.equal(orderPlan(run,payload,[],week).work.length,0)
  }
  cut.segments[0]!.seconds=7
  cut.titleTimes[0]!.end=8
  assert.equal(orderPlan(run,payload,[],week).work.length,0)
  cut.titleTimes[0]!.end=6
  variant.script="შეცვლილი ტექსტი"
  assert.equal(orderPlan(run,payload,[],week).work.length,0)
})
