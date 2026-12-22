// Operator-only repair for the first-party site. No web endpoint, background
// trigger or customer flag. Independently check the public calculator before
// invoking. An explicit price correction is not a new free study.
import type {Pool} from "pg"
import {quote} from "../lib/billing/flitt.mjs"
import {serialized} from "../lib/billing/orders"
import type {StudyResult,StudyInput} from "../lib/brand/initial-study"
import {researchReport} from "../lib/brand/research-report"
import {readDiscovery,recordDiscoveryModelRun} from "../infrastructure/postgres/brand-discovery-store"
import {readStrategyView} from "../infrastructure/postgres/social-strategy-store"
import {readPlanningRun} from "../infrastructure/postgres/weekly-planning-store"
import {readWeeklyPosts} from "../infrastructure/postgres/weekly-posts-store"
import {createBrandReasoner,type BrandReasoner} from "../infrastructure/models/brand-reasoning"
import {compileLandscapeContext} from "../application/brand-discovery/advance"
import {BUYER_PROMPT,BUYER_SCHEMA,makeBuyerInput,validateBuyerResearch,type PriceRecord,type BuyerResearch} from "../blueprints/social/brand-discovery/commercial"

const source="https://unda.pro/social/#pricing"
export function calculatorEvidence(capturedAt:string){
  const prices:PriceRecord[]=[]
  for(const plan of ["solo","studio","agency"])for(const period of ["month","year"]){
    const q=quote(plan,period)
    if(!q)throw Error("No quote")
    const name=[q.name,q.brands,period==="month"?"თვეში":"წელიწადში"].join(" · ")
    prices.push({id:"p"+(prices.length+1),name,kind:"listed",amount:String(q.price),currency:"GEL",
      evidence:name+" · "+q.price+" ₾",url:source,capturedAt})
  }
  return prices
}

type Target={owner_id:string;workspace_id:string;brand_id:string;id:string;input:StudyInput;result:StudyResult}
const target=`SELECT f.owner_id,f.workspace_id,f.brand_id,f.input#>>'{flow,id}' id,f.input,f.result
 FROM free_studies f JOIN workspaces w ON w.id=f.workspace_id AND w.owner_user_id=f.owner_id
 JOIN auth_user u ON u.id=f.owner_id AND u."emailVerified"
 JOIN brand_profiles p ON p.brand_id=f.brand_id AND NOT p.archived
 WHERE f.status='ready' AND f.result->>'engine'='f1' AND f.input->>'name'='UNDA'
 AND f.input->>'website'='https://unda.pro/' AND p.name=f.input->>'name' AND p.website=f.input->>'website'
 AND f.input#>'{flow,previous}' IS NOT NULL AND f.input#>'{flow,priceReview}' IS NULL
 AND NOT EXISTS (SELECT 1 FROM sandbox_checkouts WHERE workspace_id=w.id AND cycle_start IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM workspace_subscriptions WHERE workspace_id=w.id)`

export async function reviewFirstPartyPrices(pool:Pool,observed:string,model?:BrandReasoner){
  const lock=await pool.connect()
  const name="initial-study:unpriced-calculator"
  try{
    if(!(await lock.query("SELECT pg_try_advisory_lock(hashtext($1)) locked",[name])).rows[0]?.locked)return false
    const {rows}=await pool.query<Target>(target)
    if(rows.length!==1)return false
    const {owner_id:owner,workspace_id:workspace,brand_id:brand,id,input,result}=rows[0]!
    const [d,view,run,posts]=await Promise.all([readDiscovery(pool,owner,id),readStrategyView(pool,owner,brand),
      readPlanningRun(pool,owner,id),readWeeklyPosts(pool,owner,id)])
    const s=view.latest
    if(!d||d.brandId!==brand||d.status!=="ready"||!d.payload.buyerResearch||d.payload.prices?.length||
      !s||s.id!==id||s.status!=="proposed"||!s.payload.proposal||run?.status!=="ready"||!posts?.payload.outlineOnly)return false
    const prices=calculatorEvidence(new Date().toISOString())
    if(prices.map(p=>p.amount).join(",")!==observed)return false
    const original=d.payload
    const revised={...original,prices}
    const facts=makeBuyerInput(revised,compileLandscapeContext(revised).audiences)
    const reason=model??createBrandReasoner(r=>recordDiscoveryModelRun(pool,d,r))
    const buyerResearch=await reason<BuyerResearch>({
      step:"buyer_decision",version:"calculator-review-v1",schema:BUYER_SCHEMA,
      prompt:BUYER_PROMPT+" Reassess the same decisions with the verified calculator data. Keep monthly and annual totals distinct. Explain tradeoffs concretely in Georgian. Match the relevant price IDs to each decision. Never assign a package amount to a custom project.",
      input:{...facts,prior:original.buyerResearch,calculator:"Public tariff by total number of brands. Over ten is by agreement. No charge for a single initial research and plan. Test checkout does not collect funds."},
      validate:v=>validateBuyerResearch(v as BuyerResearch,facts),
    })
    if(validateBuyerResearch(buyerResearch,facts).length)throw Error("Invalid comparison")
    const payload={...revised,buyerResearch}
    const report=researchReport(input,result.evidence.site,{...d,payload},s.payload.proposal,run,posts)
    if(!report.research||!result.research||report.week.items.map(p=>p.date+p.title).join()!==result.week.items.map(p=>p.date+p.title).join())
      throw Error("Changed schedule")
    const review={source,capturedAt:prices[0]!.capturedAt,prices:prices.map(({name,amount,currency})=>({name,amount,currency}))}
    const updated={...result,research:{...result.research,buyers:report.research.buyers,priceReview:review},week:report.week}
    // Preserve original evidence and every prior approval state. Strategy
    // and weekly snapshots continue to describe what their models received.
    return await serialized(pool,workspace,async db=>{
      const check=await db.query<Target>(target+" FOR UPDATE OF f,p")
      if(check.rows.length!==1||check.rows[0]?.id!==id||check.rows[0].owner_id!==owner)return false
      const saved=await db.query(`UPDATE brand_discovery_sessions SET payload=$4,updated_at=now()
        WHERE id=$1 AND owner_user_id=$2 AND brand_id=$3 AND status='ready' AND payload=$5::jsonb
        AND EXISTS(SELECT 1 FROM social_strategies WHERE id=$1 AND status='proposed')`,[id,owner,brand,payload,original])
      if(!saved.rowCount)throw Error("Changed discovery")
      const changed=await db.query(`UPDATE free_studies SET input=jsonb_set(input,'{flow,priceReview}',
        jsonb_build_object('priorReport',result,'priorBuyerResearch',$4::jsonb,'source',$5::text)),result=$3
        WHERE owner_id=$1 AND brand_id=$2 AND status='ready' AND result=$6::jsonb`,
        [owner,brand,updated,original.buyerResearch,source,result])
      if(!changed.rowCount)throw Error("Changed report")
      return true
    })
  }finally{
    try{await lock.query("SELECT pg_advisory_unlock(hashtext($1))",[name])}finally{lock.release()}
  }
}
