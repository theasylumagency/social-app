import { shift, type Channel } from "../../application/analytics/brand-overview"
import type { DiscoverySession } from "../../blueprints/social/brand-discovery/model"
import { preparationTasks } from "../../blueprints/social/ideas/preparation"
import type { SocialStrategyProposal } from "../../blueprints/social/strategy/model"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import type { Snapshot } from "../preview/website"
import { studyEvidence, type StudyBuyer, type StudyInput, type StudyPlacement, type StudyResult } from "./initial-study"
import type { Plan } from "./strategy"
import { currentWeek } from "../../application/dashboard/model"
import { shortReport } from "../../application/short-study/steps"
import { withoutCaveats, type StudyBuyers, type StudyMarket, type StudySample } from "../../blueprints/social/study/model"

// A buyer can compare several products and variants. Resolve references before
// projecting the public fields, never join on name or treat a sale as current.
function buyerDecisions({payload}:DiscoverySession):StudyBuyer[]{
  const offers=new Map(payload.understanding?.offers.map((offer,i)=>["o"+(i+1),offer.name]))
  const prices=new Map(payload.prices?.map(p=>[p.id,p]))
  return (payload.buyerResearch?.decisions??[]).map(d=>({
    offers:d.offerKeys.flatMap(key=>offers.get(key)??[]),
    prices:d.priceIds.flatMap(key=>{
      const p=prices.get(key)
      if(!p)return []
      const {name,sku,kind,amount,currency,capturedAt}=p
      return [{name,...(sku?{sku}:{}),kind,amount,currency,capturedAt}]
    }),
    buyer:d.buyer,question:d.question,alternatives:d.alternatives,noPurchase:d.noPurchase,value:d.value,
    priceReasoning:d.priceReasoning,trust:d.trust,timing:d.timing,marketComparison:d.marketComparison,
    firstTest:d.firstTest,disconfirm:d.disconfirm,
  }))
}

const unique=(items:string[])=>[...new Set(items.map(s=>s.trim()).filter(Boolean))]
const supported=(s:string):s is Channel=>s==="facebook"||s==="instagram"||s==="linkedin"

// Read only from completed stages. Nothing in this projection generates
// copy, reconstructs a missing stage, or approves a proposal on the owner's behalf.
export function researchReport(input:StudyInput,site:Snapshot|null,d:DiscoverySession,strategy:SocialStrategyProposal,run:PlanningRun,posts:PostsBatch):StudyResult{
  const u=d.payload.understanding
  const plan=run.payload.plan
  const outline=posts.payload.outline
  if(!u||!plan||!outline||d.brandId!==run.brandId||d.ownerId!==run.ownerId||posts.runId!==run.id||
    run.week!==plan.startsOn||posts.status!=="ready"||Object.keys(posts.payload.copies).length||
    (outline.posts.length&&!posts.payload.outlineOnly))throw Error("Incomplete research report")

  const start=run.week
  const tasks=preparationTasks(posts.payload,start,run.brandId,posts.updatedAt,run.payload.plannedOn)
  // Keep the original post index until after joining preparation tasks.
  const items=outline.posts.map((p,i):StudyPlacement=>{
    const channels=p.channels.map(c=>c.channel)
    if(!channels[0]||!Number.isInteger(p.dayOffset)||p.dayOffset<0||p.dayOffset>6)throw Error("Invalid schedule")
    const checks=tasks.filter(t=>t.postKeys.includes("p"+(i+1))).map(({deadline,action})=>({deadline,action}))
    return {...(p.visual.kind==="video"?{videoSource:"original" as const}:{}),title:p.title,why:p.why,format:p.format,date:shift(start,p.dayOffset),channel:channels[0],channels,
      ...(checks.length?{checks}:{}),...(p.preparationFallback?{fallback:p.preparationFallback}:{}),
      ...(p.consideration?{consideration:p.consideration}:{})}
  }).sort((a,b)=>a.date.localeCompare(b.date))
  const primary=plan.audienceFocus.primary
  const audience=d.payload.landscape?.entries.find(e=>e.source===primary.source&&e.audience.id===primary.id)?.audience.name
  const channels=strategy.channels.map(({channel,role,action,reason})=>({channel,role,action,reason}))
  const measurement=strategy.measurement.map(({level,signal,interpretation})=>({level,signal,interpretation}))
  const progress=unique(run.payload.review?.progressSignals??[])
  const pages=unique(d.payload.sources.filter(s=>s.url).map(s=>s.title))
  const evidence=studyEvidence(input,site,new Date(d.payload.sources.find(s=>s.url)?.capturedAt??d.updatedAt))

  // The older cabinet needs an enum and a single signal to import an outline.
  // The research screen uses the actual decision and its measurement criteria.
  const priority=measurement.some(m=>m.level==="downstream")?"demand":"dialogue"
  const brief=strategy.plan.audienceChange
  const proposal:Plan={
    priority,brief,objective:strategy.objective,rationale:strategy.rationale,signal:"engagement",threshold:null,
    topic:input.topic||plan.objective.objective,
    path:unique([brief,strategy.plan.journey,strategy.plan.commercialBridge]),
    roles:channels.flatMap(c=>supported(c.channel)&&c.action!=="doNotUse"?[{channel:c.channel,reason:c.reason}]:[]),
    format:items.some(p=>p.consideration?.series)?"series":"single",
  }
  return {
    engine:"f1",summary:u.summary,evidence,findings:[],start,plan:proposal,
    strengths:unique(u.distinctiveSignals.map(s=>s.statement)),
    gaps:unique(u.openQuestions.map(q=>q.question)),
    research:{positioning:u.positioning,buyers:buyerDecisions(d),pages,horizon:strategy.horizon,
      channels,measurement,...(audience?{audience}:{}),progress,schedule:outline.summary},
    week:{strategy:null,priority,brief,signal:proposal.signal,stage:0,goal:strategy.objective,
      focus:plan.objective.objective,basis:plan.objective.rationale,items,deferred:[...plan.objective.deliberateOmissions],
      watch:progress.join(" ")||measurement.map(m=>m.signal).join(" ")},
  }
}

/** The short study ends before any weekly planning. The cabinet needs a strategy
 * to import after payment, so the plan is real and the week stays empty. */
export function shortStudyReport(input:StudyInput,site:Snapshot|null,d:DiscoverySession,strategy:SocialStrategyProposal,
  work:{market:StudyMarket|null;buyers:StudyBuyers;sample:StudySample},now:Date):StudyResult{
  const u=d.payload.understanding
  if(!u)throw Error("Incomplete research report")
  const short=shortReport(d.payload,work.market,work.buyers,work.sample,strategy)
  const active=short.channels.filter(c=>["continue","activate","add"].includes(c.action))
  const brief=strategy.plan.audienceChange
  const plan:Plan={
    priority:strategy.measurement.some(m=>m.level==="downstream")?"demand":"dialogue",brief,
    objective:strategy.objective,rationale:strategy.rationale,signal:"engagement",threshold:null,
    topic:input.topic||work.sample.post.title,
    path:unique([brief,strategy.plan.journey,strategy.plan.commercialBridge]),
    roles:active.flatMap(c=>supported(c.channel)?[{channel:c.channel,reason:c.reason}]:[]),format:"single",
  }
  return {
    engine:"short",short,summary:withoutCaveats(u.summary),findings:[],start:currentWeek(now),plan,
    evidence:studyEvidence(input,site,new Date(d.payload.sources.find(s=>s.url)?.capturedAt??d.updatedAt)),
    strengths:unique(u.distinctiveSignals.map(s=>s.statement)).slice(0,4),gaps:work.buyers.questions,
    week:{strategy:null,priority:plan.priority,brief,signal:plan.signal,stage:0,goal:strategy.objective,focus:"",basis:"",items:[],deferred:[],watch:""},
  }
}
