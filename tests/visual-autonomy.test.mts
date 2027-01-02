import assert from "node:assert/strict"
import test from "node:test"
import sharp from "sharp"
import { regularFeedPilot } from "../src/blueprints/social/regular-feed"
import { illustratedPuzzle, needsClientOriginal, validateVisualSource } from "../src/blueprints/social/weekly-planning/visual-source"
import { screenplayForFrames, timelineIssues } from "../src/blueprints/social/weekly-planning/video-team"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { applyCard } from "../src/application/weekly-planning/order-card"
import { orderPlan } from "../src/application/weekly-planning/order-plan"
import { cost, orderRevision } from "../src/infrastructure/postgres/order-record"
import type { PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"
import { planningFixture } from "./weekly-planning-fixture"

test("the depiction determines authenticity, independent of the brand's sector",()=>{
  const post=scheduleFixture().posts[0]!
  post.title="ახალი წელი"
  post.brief={job:"მილოცვა",takeaway:"კეთილი სურვილები",points:[],mustNotSay:[]}
  post.visual.description="თოვლი"
  post.visual.frames=["საახალწლო ფიფქები"]
  for(const summary of ["საცხობი","რესტორანი","მაღაზია","ხელოვნება"])
    assert.deepEqual(validateVisualSource(post,{summary,offers:[]}),[])
  const brand={summary:"საცხობი",offers:[]}
  const older=structuredClone(post)
  delete older.visual.source
  assert.ok(needsClientOriginal(older,brand))
  older.visual.description="A real product image"
  assert.ok(needsClientOriginal(older,{summary:"მაღაზია",offers:[]}))
  post.visual.source="client_original"
  assert.ok(needsClientOriginal(post,brand))
  post.visual.source="illustrative"
  for(const title of ["ჩვენი ტორტი","იპოვე სურათზე თოვლის ფიფქი","ნამდვილი ფოტო"]){
    post.title=title
    assert.ok(validateVisualSource(post,brand).length)
  }
})

test("the film team selects distinct proposed scenes. The quote includes each still once and the film duration",async()=>{
  const run=await planningFixture()
  const outline=scheduleFixture()
  outline.posts.length=1
  const post=outline.posts[0]!
  post.format="reel"
  post.visual={source:"illustrative",kind:"video",aspectRatio:"9:16",description:"მოგზაურობა",frames:["მდინარე","მთა","ხიდი","ბილიკი"]}
  const cut={script:"",onScreenText:[],treatment:"ერთი მოგზაურობა",segments:[{action:"სვლა",speech:"",seconds:15},{action:"გადასვლა",speech:"",seconds:8}],titleTimes:[]}
  const payload:PostsPayload={outline,copies:{p1:copyFixture()},review:null,repairs:0,
    editorial:{active:["instagram"],first:{},replies:{},briefs:{creative:"",channels:{}},videoPaused:false,scripts:{p1:cut}}}
  const make=()=>orderPlan(run,payload,[],run.week)
  const legacy=make()
  assert.deepEqual(legacy.blocked,[])
  assert.equal(legacy.total,47)
  const revision=orderRevision(payload,[])
  for(const referenceFrames of [[2],[2,1],[3,1,4]]){
    const selected={...cut,referenceFrames,segments:cut.segments.map((s,i)=>({...s,soundCue:i?"მდინარის ხმა.":""}))}
    assert.deepEqual(validateSchema(selected,screenplayForFrames(4)),[])
    assert.deepEqual(timelineIssues(selected,4),[])
    payload.editorial!.scripts!.p1=selected
    const plan=make()
    assert.notEqual(orderRevision(payload,[]),revision)
    assert.deepEqual(plan.blocked,[])
    assert.equal(plan.total,46+referenceFrames.length)
    assert.equal(plan.total,plan.work.reduce((sum,item)=>sum+cost(item),0))
    const images=plan.work.filter(w=>w.type==="image")
    const film=plan.work.find(w=>w.type==="movie")!
    assert.deepEqual(JSON.parse(film.concept).segments,selected.segments)
    assert.deepEqual(film.references,images.map(w=>w.id))
    assert.deepEqual(images.map(w=>JSON.parse(w.prompt.split("\n").at(-1)!).frame),referenceFrames.map(n=>post.visual.frames[n-1]))
  }
  for(const referenceFrames of [[],[1,1],[1,2,3,4],[5],[0],[2.5]]){
    const selected={...cut,referenceFrames}
    assert.ok(timelineIssues(selected,4).length)
    payload.editorial!.scripts!.p1=selected
    const plan=make()
    assert.ok(plan.blocked.length)
    assert.equal(plan.total,0)
    assert.deepEqual(plan.work,[])
  }
})

test("art direction controls the text edge. Automatic placement chooses quieter space while old requests keep bottom",async()=>{
  const width=660,height=660
  const pixels=Buffer.alloc(width*height,210)
  for(let i=height/2;i<height;i++)pixels.fill(i%44<22?255:0,i*width,(i+1)*width)
  const image={width,height,content:await sharp(pixels,{raw:{width,height,channels:1}}).png().toBuffer(),
    metadata:{},providerAssetId:null,providerCostUsd:null,providerRequestId:null}
  const overlay={heading:"ზამთარი",body:"ერთი ფიფქი < ორი ფიფქი"}
  for(const placement of [undefined,"top","bottom","auto"] as const){
    const result=await applyCard(image,placement?{...overlay,placement}:overlay)
    assert.equal(result.metadata.cardPlacement,placement==="auto"?"top":placement??"bottom")
    const meta=await sharp(result.content).metadata()
    assert.equal(meta.width,width)
    assert.equal(meta.height,height)
  }
})

test("the card quote conveys per-frame author intent without hardwiring a crop",async()=>{
  const run=await planningFixture()
  const outline=scheduleFixture()
  outline.posts.length=1
  const post=outline.posts[0]!
  post.format="carousel"
  post.visual={kind:"slides",source:"illustrative",aspectRatio:"4:5",description:"თოვლი",frames:["ტექსტი ზემოთ","ტექსტი ქვემოთ","მზე"]}
  const copy=copyFixture()
  for (const variant of copy.variants)
    variant.frames=post.visual.frames.map((_,i)=>({heading:"",body:"დღე "+i}))
  const quote=orderPlan(run,{outline,copies:{p1:copy},review:null,repairs:0},[],run.week)
  assert.deepEqual(quote.blocked,[])
  assert.deepEqual(quote.work.map(w=>w.type==="image" && w.overlay?.placement),["top","bottom","auto"])
  for(const item of quote.work) if(item.type==="image")assert.doesNotMatch(item.prompt,/40%|60%/)
})

test("an invented illustrated puzzle can use its own drawing while real originals remain locked",()=>{
  const p=scheduleFixture().posts[0]!
  p.title="იპოვე სურათზე დამალული ნივთი"
  p.brief={job:"იპოვე სურათზე ქუდი",takeaway:"ვინ გაიარა?",points:[],mustNotSay:[]}
  p.visual.frames=["ხის ქვეშ წითელი ქუდი"]
  for(const description of ["გამოგონილი ქუჩის ილუსტრაცია", "A newly drawn fictional scene", "ილუსტრირებულ რუკაზე დამალული ქუდი"]){
    p.visual.description=description
    p.visual.source="illustrative"
    assert.equal(illustratedPuzzle(p),regularFeedPilot)
    assert.equal(needsClientOriginal(p),!regularFeedPilot)
    p.visual.source="client_original"
    assert.equal(illustratedPuzzle(p),regularFeedPilot)
    assert.equal(needsClientOriginal(p),true)
  }
  delete p.visual.source
  assert.equal(illustratedPuzzle(p),false)
  assert.equal(needsClientOriginal(p),true)
  p.visual.source="illustrative"
  for(const desc of ["a clue","a drawn scene","Fictional illustration of our product","გამოგონილი სცენის ილუსტრაცია, მხატვრის ხელმოწერა",
    "Fictional illustration with a real photograph", "გამოგონილი ილუსტრაცია ტექნიკური ზომებით"]){
    p.visual.description=desc
    assert.equal(illustratedPuzzle(p),false)
    assert.ok(validateVisualSource(p).length)
  }
  p.visual.description="Fictional illustration with a hidden clue"
  p.visual.frames=["ბილიკზე 12 ნაფეხურია"]
  assert.equal(illustratedPuzzle(p),regularFeedPilot)
  for(const frame of ["მოცემულია 12 სმ", "ZX-125", "ZX125", "MK 125GS"]){
    p.visual.frames=[frame]
    assert.equal(illustratedPuzzle(p),false)
  }
  p.visual.frames=["A path with 12 footprints"]
  p.visual.kind="photo"
  assert.equal(illustratedPuzzle(p),false)
  p.visual.kind="slides"
  p.format="carousel"
  p.visual.frames.push("პასუხი")
  assert.equal(illustratedPuzzle(p),regularFeedPilot)
  p.contrast={property:"dimensions",leftKey:"a",rightKey:"b",buyerRelevance:"ზომის შედარება"}
  assert.equal(illustratedPuzzle(p),false)
})
