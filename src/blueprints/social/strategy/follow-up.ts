import type { BrandReasoner } from "../../../infrastructure/models/brand-reasoning"
import { modelFailure } from "../../../infrastructure/models/runtime-policy"
import { copiedRemarks, sensitive } from "../brand-discovery/validation"
import { validatePlanningProse } from "../weekly-planning/validation"
import type { MarketPriority, StrategyCouncil } from "./council"
import { inquireMarket, type MarketAnswer } from "./market-inquiry"
import type { SocialStrategyProposal } from "./model"

type Request = { origin:"director" | "researcher"; question:string; changeIf:string }
export type Recommendation = SocialStrategyProposal & {
  weeklyGoal:string; spend:string; reviewWhen:string; revisionSummary?:string
  marketPriority?:MarketPriority; inquiry?:Request | null
}

type Brief = { request:Request; asOf:string; before:MarketPriority }
export type ResearchReturn = Brief & {answer:MarketAnswer}
export type MarketFollowUp =
  | {stage:"withheld"}
  | (Brief & {stage:"pending"; initial:Recommendation})
  | (ResearchReturn & {stage:"received"; initial:Recommendation})
  | (ResearchReturn & {stage:"considered" | "unreviewed"})

function recoverable(error:unknown) {
  const kind = modelFailure(error).kind
  return ["http","timeout","network","contract","incomplete","protocol"].includes(kind)
}
const unavailable:MarketAnswer = {status:"unavailable",sources:[],assessment:"",
  limits:"დამატებითი კვლევის პასუხი ვერ მივიღეთ. თავდაპირველი შეფასება ძალაში რჩება."}

// Keep the full fallback only until the worker has made its decision. A pending
// checkpoint is a dispatch boundary: after interruption never pay twice for an
// uncertain search. A received checkpoint can retry just the final reading.
export async function withMarketInquiry(options:{
  council:StrategyCouncil; checkpoint:()=>Promise<void>; publicReason:BrandReasoner
  decide:(followUp?:ResearchReturn)=>Promise<Recommendation>
  notes:string[]; keys:string[]; hasInitiative:boolean
}):Promise<Recommendation> {
  const {council,checkpoint,publicReason,decide,notes,keys}=options
  const saved=council.investigation
  let initial:Recommendation, report:ResearchReturn
  if (saved?.stage==="pending" || saved?.stage==="received") {
    initial=saved.initial
    report={request:saved.request,asOf:saved.asOf,before:saved.before,
      answer:saved.stage==="received" ? saved.answer : unavailable}
  } else {
    const {inquiry, ...choice}=await decide()
    initial=choice
    if (!keys.length || !inquiry || !choice.marketPriority) return initial
    const {question,changeIf,origin}=inquiry
    // A poor optional question must neither escape to search nor block a useful plan.
    if ((origin==="researcher" && !options.hasInitiative) || sensitive.test(question) ||
        copiedRemarks(notes,[question]).length || validatePlanningProse(question,keys).length ||
        question.trim()===changeIf.trim()) {
      council.investigation={stage:"withheld"}
      return initial
    }
    const brief:Brief={request:inquiry,asOf:new Date().toISOString(),before:choice.marketPriority}
    council.investigation={...brief,stage:"pending",initial}
    await checkpoint()
    let answer:MarketAnswer
    try {
      // No internal recommendation, private rationale, owner material or case IDs.
      answer=await inquireMarket(publicReason,question,brief.asOf)
    } catch (error) {
      if (!recoverable(error)) throw error
      answer=unavailable
    }
    report={...brief,answer}
    council.investigation={...report,stage:"received",initial}
    await checkpoint()
  }
  if (report.answer.sources.length) {
    try {
      const revised=await decide(report)
      council.investigation={...report,stage:"considered"}
      return revised
    } catch (error) {
      if (!recoverable(error)) throw error
    }
  }
  council.investigation={...report,stage:"unreviewed"}
  return initial
}
