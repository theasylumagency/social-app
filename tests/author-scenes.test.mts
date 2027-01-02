import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { OutlinePresentation, CopyPresentation } from "../src/app/cabinet/outline-presentation"
import { orderPlan } from "../src/application/weekly-planning/order-plan"
import { authorScenes, scheduleFrames } from "../src/blueprints/social/weekly-planning/author-scenes"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import type { PostOutline, PostsBatch, PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { presentOutline } from "../src/lib/brand/outline-document"
import { orderRevision } from "../src/infrastructure/postgres/order-record"

const week="2026-12-28"
const run={id:"r",week,brandId:"brand",payload:{basis:{payload:{understanding:{name:"ბაღი",offers:[]}}}}} as unknown as PlanningRun

function sample(detail="წითელი კვალი · ტექსტი ზემოთ") {
  const scenes=["ა".repeat(610)+detail+"ბ".repeat(610),"ცარიელი მაგიდა."]
  const post:PostOutline={format:"carousel",channels:[{channel:"facebook",reason:""}],creativeDirectionKey:"c1",
    title:"ნაკვალევი",why:"რა დარჩა?",directionKey:"d1",dayOffset:0,
    brief:{job:"",takeaway:"",points:[],mustNotSay:[]},
    visual:{source:"illustrative",producer:"illustrator",kind:"slides",aspectRatio:"4:5",description:"ნახატი.",frames:scheduleFrames(scenes)}}
  const slides=scenes.map(()=>({heading:"",body:"ახალი ტექსტი"}))
  const payload:PostsPayload={studioReview:true,studioPause:true,repairs:0,review:null,
    outline:{summary:"",channelReason:"",cadenceReason:"",posts:[post]},
    copies:{p1:{variants:[{channel:"facebook",caption:"განახლებული ტექსტი",frames:slides,script:"",onScreenText:[]}]}},
    editorial:{active:["facebook"],videoPaused:true,briefs:{creative:"PRIVATE",channels:{}},first:{},replies:{},
      selections:{c1:{format:post.format,producer:"illustrator",date:week,ideaKey:null,share:null,
        directionKey:"d1",purpose:"interest",reaction:"",signal:"",concept:"PRIVATE",visualPreview:"ნახატი.",
        original:{title:post.title,caption:"PRIVATE",slides:scenes.map(()=>({heading:"",body:"PRIVATE"})),needs:"PRIVATE",sound:null,frames:scenes}}}}}
  return {post,payload,scenes}
}

test("the ordered card retains the complete scene and current overlay, without production notes or adjacent scenes",()=>{
  const {payload,scenes}=sample()
  const before=structuredClone(payload)
  const plan=orderPlan(run,payload,[],week)
  assert.deepEqual(plan.blocked,[])
  assert.equal(plan.total,2)
  const [a,b]=plan.work
  assert.ok(a?.type==="image" && b?.type==="image")
  assert.ok(a.prompt.includes(scenes[0]!) && !a.prompt.includes(scenes[1]!))
  assert.ok(b.prompt.includes(scenes[1]!) && !b.prompt.includes(scenes[0]!))
  assert.equal(a.overlay?.body,"ახალი ტექსტი")
  assert.equal(a.overlay?.placement,"top")
  assert.doesNotMatch(a.prompt,/PRIVATE|ახალი ტექსტი/)
  assert.deepEqual(payload,before)
  const locked=orderPlan(run,sample(" our actual product ").payload,[],week)
  assert.ok(locked.blocked.length && !locked.work.length)
})

test("only a matching wordless carousel card skips typesetting, and still receives one image",()=>{
  const {payload}=sample()
  const selection=payload.editorial!.selections!.c1!
  payload.copies.p1!.variants[0]!.frames[0]={heading:"",body:""}
  assert.ok(orderPlan(run,payload,[],week).blocked.length)
  selection.original!.slides[0]={heading:"",body:""}
  const plan=orderPlan(run,payload,[],week)
  assert.deepEqual(plan.blocked,[])
  assert.equal(plan.total,2)
  const [silent,lettered]=plan.work
  assert.ok(silent?.type==="image" && !silent.overlay && silent.prompt.includes("wordless"))
  assert.ok(lettered?.type==="image" && lettered.overlay)
  delete selection.original
  assert.ok(orderPlan(run,payload,[],week).blocked.length)
})

test("changing the middle of a long scene changes the order revision, unlike private needs",()=>{
  const {payload}=sample()
  const changed=sample("ყვითელი კვალი").payload
  assert.deepEqual(payload.outline,changed.outline)
  const revision=orderRevision(payload,[])
  assert.notEqual(orderRevision(changed,[]),revision)
  payload.editorial!.selections!.c1!.original!.needs="სხვა პირადი შენიშვნა"
  assert.equal(orderRevision(payload,[]),revision)
})

test("edits, ambiguous keys and mismatched brands cannot recover a stale frame",()=>{
  const {payload,post}=sample()
  const other={key:"c1",brandId:"other"} as NonNullable<PostsPayload["ideaBank"]>[number]
  assert.equal(authorScenes({...payload,ideaBank:[other]},post,run.brandId),undefined)
  payload.outline!.posts.push(structuredClone(post))
  assert.equal(authorScenes(payload,post,run.brandId),undefined)
  payload.outline!.posts.pop()
  post.visual.frames[0]="ახალი კადრი"
  assert.equal(authorScenes(payload,post,run.brandId),undefined)
  const first=orderPlan(run,payload,[],week).work[0]
  assert.ok(first?.type==="image" && first.prompt.includes("ახალი კადრი"))
  assert.doesNotMatch(first.prompt,/წითელი კვალი/)
})

test("a long sequence fits six schedule slots and remains intact in both owner disclosures",()=>{
  const {payload,post}=sample()
  const scenes=Array.from({length:10},(_,i)=>"სცენა "+i+" "+ "🌸".repeat(400)+" ბოლო "+i)
  post.format="reel"
  post.visual.kind="video"
  post.visual.aspectRatio="9:16"
  post.visual.frames=scheduleFrames(scenes)
  assert.equal(post.visual.frames.length,6)
  assert.ok(post.visual.frames.every(s=>s.length<=400 && !/[\uD800-\uDFFF]/u.test(s)))
  const selected=payload.editorial!.selections!.c1!
  selected.format="reel"
  selected.original!.frames=scenes
  selected.original!.slides=[]
  payload.copies.p1!.variants[0]!.frames=[]
  payload.editorial!.scripts={p1:{treatment:"საღამო",script:"",onScreenText:[],referenceFrames:[2],
    segments:[{seconds:6,action:"ყვავილი იშლება.",speech:""}],titleTimes:[]}}
  const plan=orderPlan(run,payload,[],week)
  assert.deepEqual(plan.blocked,[])
  assert.equal(plan.work.length,2)
  const [reference]=plan.work
  assert.ok(reference?.type==="image" && reference.prompt.includes(scenes[1]!) && !reference.prompt.includes(scenes[2]!))
  const batch={runId:"r",payload} as PostsBatch
  const doc=presentOutline(run,batch,[]).presentation!
  assert.deepEqual(doc.items[0]!.scenes,scenes)
  assert.doesNotMatch(JSON.stringify(doc),/PRIVATE/)
  const item={...doc.items[0]!,copy:"ტექსტი",visual:""}
  const outline=createElement(OutlinePresentation,{document:doc})
  const ready=createElement(CopyPresentation,{posts:{items:[item],tasks:[],notes:[],status:"ready",error:null},week,objective:""})
  for(const view of [outline,ready]) {
    const page=new JSDOM(renderToStaticMarkup(view)).window.document
    const details=page.querySelector("details.op-copy-detail")!
    assert.equal(details.hasAttribute("open"),false)
    assert.deepEqual([...details.querySelectorAll("li p")].map(p=>p.textContent),scenes)
  }
})
