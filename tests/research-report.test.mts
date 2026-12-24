import assert from "node:assert/strict"
import {test} from "node:test"
import {JSDOM} from "jsdom"
import {act,createElement} from "react"
import {createRoot} from "react-dom/client"
import {renderToStaticMarkup} from "react-dom/server"
import {Waiting} from "../src/app/research/controls"
import {StudyView,FreeOverview} from "../src/app/research/study-view"
import {researchReport} from "../src/lib/brand/research-report"
import type {FreeStudy,StudyResult} from "../src/lib/brand/free-study"
import {emptyDiscovery,type DiscoverySession} from "../src/blueprints/social/brand-discovery/model"
import type {PlanningRun} from "../src/blueprints/social/weekly-planning/model"
import type {PostsBatch} from "../src/blueprints/social/weekly-planning/posts"
import {understanding} from "./brand-discovery-fixture"
import {strategyProposal} from "./social-strategy-fixture"
import {preparationFixture} from "./weekly-preparation-fixture"
import {copyFixture} from "./weekly-posts-fixture"

const input={name:"Workshop",website:"https://workshop.example/",notes:"",topic:"შეფასება",voice:"formal"}
const at="2026-01-03T12:15:00Z"
const ownerId="owner",brandId="workshop",week="2026-01-05"

function fixture(){
  const d:DiscoverySession={
    id:"discovery",status:"ready",step:"ready",ownerId,brandId,revision:1,error:null,leaseUntil:null,updatedAt:at,
    payload:{...emptyDiscovery({...input,language:"ka"}),understanding:{...understanding},
      sources:[{key:"s1",url:input.website+"private",text:"private source",title:"სახელოსნოს ფასები",capturedAt:at}],
      prices:["71.90","89.00"].map((amount,i)=>({id:"price-"+i,sku:"SKU-"+i,name:"აღდგენა",currency:"GEL",kind:i?"regular":"sale",amount,
        capturedAt:at,url:input.website+"private",evidence:"private quote"})),
      buyerResearch:{decisions:[{offerKeys:["o1"],priceIds:["price-0"],buyer:"ჩანთის მფლობელი",question:"ღირს ამ ჩანთის შეკეთება?",
        alternatives:["ახალი ჩანთა"],noPurchase:"გადადება",value:"ხსოვნა",priceReasoning:"აღდგენის ღირებულება",trust:"ანალოგი",
        timing:"გასვლის წინ",marketComparison:"ადგილობრივი სახელოსნოები",firstTest:"სატესტო შეკითხვა",disconfirm:"პასუხი არ მოვიდა"}]},
    }}
  const strategy=strategyProposal()
  const run={id:"run",ownerId,brandId,week,status:"ready",payload:{
    review:{progressSignals:["რამდენმა გამოგზავნა ფოტო"]},
    plan:{startsOn:week,audienceFocus:{primary:{id:"buyer",source:"operator"}},
      objective:{objective:"პირველი შეფასების მიღება",rationale:"შეკითხვაზე პასუხი",deliberateOmissions:[]}}
  }} as unknown as PlanningRun
  const payload=preparationFixture(brandId,true)
  payload.copies={}
  payload.outlineOnly=true
  const post=payload.outline!.posts[0]!
  post.consideration={readerInterest:"ხელობის შეფასება",purchaseStep:"ფოტოს გაგზავნა",series:null,
    boost:{decision:"observe",reason:"ჯერ ადრეა",signal:"პირველი ხარისხიანი გამოხმაურება",study:null}}
  payload.outline!.posts.reverse()
  const posts:PostsBatch={runId:run.id,status:"ready",step:"ready",error:null,leaseUntil:null,approvedAt:null,updatedAt:at,payload}
  return {d,posts,run,strategy,report:()=>researchReport(input,null,d,strategy,run,posts)}
}
const study=(result:StudyResult):FreeStudy=>({...input,result,status:"ready",brandId,durationMs:1000,retryAt:null,createdAt:at,error:""})
const renderView=(props:Parameters<typeof StudyView>[0])=>JSDOM.fragment(renderToStaticMarkup(createElement(StudyView,props)))
const render=(result:StudyResult)=>renderView({study:study(result)})

function checkAnchors(doc:DocumentFragment){
  const ids=Array.from(doc.querySelectorAll("[id]"),node=>node.id)
  assert.equal(new Set(ids).size,ids.length,"every report target has a unique id")
  for(const link of doc.querySelectorAll('a[href^="#"]')){
    const id=link.getAttribute("href")!.slice(1)
    assert.ok(id&&doc.getElementById(id),"missing target #"+id)
  }
}

test("the free F1 reader links to each section, each topic and the saved previous assessment",()=>{
  const result=fixture().report()
  const current=study(result)
  const doc=renderView({study:{...current,previous:result},invite:true})
  assert.ok(doc.querySelector(".fs-reader"))
  checkAnchors(doc)
  for(const id of ["brief","brand","buyers","strategy","week",...result.week.items.map((_,i)=>"topic-"+(i+1))]){
    assert.ok(doc.getElementById(id),"missing section "+id)
    assert.ok(doc.querySelector('a[href="#'+id+'"]'),"missing link to "+id)
  }
  const previous='a[href="/research?view=previous"]'
  assert.ok(doc.querySelector(previous))
  assert.equal(render(result).querySelector(previous),null)
  assert.equal(doc.querySelectorAll(".fs-invite").length,1)
  assert.ok(doc.querySelector('a[href="/cabinet?tab=subscription#plans"]'))
})

test("paid, archived and pre-F1 reports keep the original report layout",()=>{
  const result=fixture().report()
  const current=study(result)
  const paid=renderView({study:current,paid:true,invite:true})
  assert.ok(paid.querySelector('a[href="/cabinet?tab=week"]'))
  assert.equal(paid.querySelector(".fs-reader,.fs-invite"),null)
  for(const paid of [true,false]){
    const archived=renderView({study:current,paid,archived:true})
    assert.ok(archived.querySelector(".fs-report #week"))
    assert.equal(archived.querySelector('.fs-reader,.fs-invite,a[href*="tab=subscription"],a[href*="tab=week"]'),null)
  }
  delete result.engine
  delete result.research
  assert.equal(render(result).querySelector(".fs-reader"),null)
})

test("F1 projects actual buyer, strategy and schedule without copying the private corpus, other variants or drafts",()=>{
  const {report,strategy,run}=fixture()
  const r=report()
  assert.equal(r.engine,"f1")
  assert.equal(r.summary,understanding.summary)
  assert.equal(r.plan.objective,strategy.objective)
  assert.equal(r.week.focus,run.payload.plan!.objective.objective)
  assert.equal(r.week.watch,"რამდენმა გამოგზავნა ფოტო")
  assert.equal(r.evidence.answers.voice?.value,"formal")
  assert.deepEqual(r.evidence.accounts,[])
  assert.deepEqual(r.research!.buyers[0]!.offers,[understanding.offers[0]!.name])
  assert.deepEqual(r.research!.buyers[0]!.prices.map(p=>[p.sku,p.amount,p.kind]),[["SKU-0","71.90","sale"]])
  assert.deepEqual(r.week.items.map(i=>i.date),["2026-01-07","2026-01-07","2026-01-09"])
  assert.deepEqual(r.week.items[1]!.channels,["facebook","instagram"])
  assert.equal(r.week.items[1]!.checks?.[0]?.deadline,"2026-01-06")
  assert.doesNotMatch(JSON.stringify(r),/private|89\.00|SKU-1|mustNotSay|caption|ideaBank|ფოტოს კუთხე/)
  const doc=render(r)
  assert.equal(doc.querySelectorAll(".fs-item").length,3)
  assert.ok(doc.querySelector("#strategy")?.textContent.includes(strategy.measurement[0]!.signal))
  assert.match(doc.querySelector("#buyers")!.textContent,/ღირს ამ ჩანთის შეკეთება\?/)
  assert.match(doc.querySelector("#buyers")!.textContent,/ფასდაკლებით · 71\.90 GEL/)
  assert.match(doc.querySelector("#week")!.textContent,/Facebook · Instagram/)
  assert.match(doc.querySelector("#week")!.textContent,/მოიპოვეთ თანხმობა/)
  assert.match(doc.querySelector("#week")!.textContent,/ფოტოს გაგზავნა/)
  assert.match(doc.querySelector("#week")!.textContent,/პირველი ხარისხიანი გამოხმაურება/)
  assert.doesNotMatch(doc.textContent,/პირველი მაჩვენებელი|მთავარი გვერდიდან ჩანს/)
})

test("a report never puts preparation before the day the plan was made or after the post",()=>{
  const {run,posts,report}=fixture()
  run.payload.plannedOn="2026-01-07"
  posts.payload.ideaBank![0]!.verdict.unlock[0]!.deadline="2026-01-04"
  assert.deepEqual(report().week.items.flatMap(i=>i.checks?.map(c=>c.deadline)??[]),["2026-01-07","2026-01-07"])
  run.payload.plannedOn="2026-01-08"
  assert.deepEqual(report().week.items.flatMap(i=>i.checks?.map(c=>c.deadline)??[]),["2026-01-07","2026-01-07"])
})

test("no evidence or no chosen schedule never fabricates a suggestion or a buyer",()=>{
  const {d,posts,report}=fixture()
  delete d.payload.buyerResearch
  d.payload.sources=[]
  d.payload.understanding!.distinctiveSignals=[]
  d.payload.understanding!.openQuestions=[]
  posts.payload.outline!.posts=[]
  posts.payload.outline!.summary="ამ კვირაში გამოქვეყნება არ იგეგმება."
  const doc=render(report())
  assert.equal(doc.querySelector("#buyers,.fs-evidence,.fs-sources,.fs-item"),null)
  assert.equal(doc.querySelector('a[href="#buyers"],a[href^="#topic-"],[id^="topic-"]'),null)
  checkAnchors(doc)
  assert.match(doc.textContent,/ამ კვირაში გამოქვეყნება არ იგეგმება/)
  assert.doesNotMatch(doc.textContent,/თარიღები და არხები ჩვენი რეკომენდაციაა/)
})

test("refuse cross-tenant, incomplete or copy-generating batches",()=>{
  const {run,posts,report}=fixture()
  run.ownerId="other"
  assert.throws(report,/Incomplete research/)
  run.ownerId=ownerId
  posts.payload.outlineOnly=false
  assert.throws(report,/Incomplete research/)
  posts.payload.outlineOnly=true
  posts.payload.copies.p1=copyFixture()
  assert.throws(report,/Incomplete research/)
})

test("both cabinet and detailed report show the actual active step while a study is running",()=>{
  const waiting:FreeStudy={...study(fixture().report()),status:"running",result:null,stage:"strategy"}
  for(const screen of [StudyView({study:waiting}),FreeOverview({study:waiting,eligible:false})]){
    assert.ok(screen)
    assert.equal(screen.type,Waiting)
    assert.equal(screen.props.stage,"strategy")
  }
})

test("printing expands the entire report and restores the reader's open sections",async t=>{
  const {window}=new JSDOM('<div id="root"></div><details id="outside"></details>',{url:"https://app.unda.pro/research"})
  const {document}=window
  const globals={window,document,self:window,IS_REACT_ACT_ENVIRONMENT:true}
  const saved=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const root=createRoot(document.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    window.close()
    for(const [key,v] of saved)if(v)Object.defineProperty(globalThis,key,v);else Reflect.deleteProperty(globalThis,key)
  })
  await act(async()=>root.render(createElement(StudyView,{study:study(fixture().report())})))
  const details=Array.from(document.querySelectorAll<HTMLDetailsElement>(".fs-report details"))
  assert.ok(details.length>=3)
  // Exercise a closed disclosure inside another closed disclosure even for a short report.
  const nested=document.createElement("details")
  details[1]!.append(nested)
  details.push(nested)
  details.forEach((el,i)=>{el.open=i===0})
  const before=details.map(el=>el.open)
  window.dispatchEvent(new window.Event("beforeprint"))
  assert.ok(details.every(el=>el.open))
  assert.equal(document.querySelector<HTMLDetailsElement>("#outside")!.open,false)
  window.dispatchEvent(new window.Event("afterprint"))
  assert.deepEqual(details.map(el=>el.open),before)
})
