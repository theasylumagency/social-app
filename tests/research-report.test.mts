import assert from "node:assert/strict"
import {test} from "node:test"
import {JSDOM} from "jsdom"
import {createElement} from "react"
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
const render=(result:StudyResult)=>JSDOM.fragment(renderToStaticMarkup(createElement(StudyView,{study:study(result)})))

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
    assert.equal(screen.type,Waiting)
    assert.equal(screen.props.stage,"strategy")
  }
})
