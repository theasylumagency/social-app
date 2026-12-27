import { creativeProduction } from "../../blueprints/social/weekly-planning/production"
import { CONCEPT_CHECK_SCHEMA, IDEA_CHECKS, type Claim, type Finding, type IdeaCheck } from "../../blueprints/social/ideas/review"
import { buildIdeaBank } from "../../blueprints/social/ideas"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import type { Commission, TeamWork } from "../../blueprints/social/creative/team"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { planningDays, CALENDAR_INSTRUCTIONS } from "./idea-bank"
import type { TeamContext } from "./team"

type Check = { checks: IdeaCheck[]; claims: Claim[]; findings: Finding[] }

// No field for taste, rank, approval, rewrite, strategy or a replacement idea.
export async function checkConcept(reason:BrandReasoner, ctx:TeamContext, work:TeamWork,
  key:string, concept:string, commission:Commission, situation:unknown) {
  const validate=(v:unknown)=>{
    const issues=validateSchema(v,CONCEPT_CHECK_SCHEMA)
    if (issues.length) return issues
    const {checks,claims}=v as Check
    if (checks.length!==IDEA_CHECKS.length || IDEA_CHECKS.some(c=>!checks.includes(c))) issues.push("Complete each check once")
    if (claims.some(c=>c.evidenceRef!==null)) issues.push("No verified evidence references are supplied")
    return issues
  }
  const report = await reason<Check>({
    step:"concept_check",version:"team-check-v1", schema:CONCEPT_CHECK_SCHEMA,validate,
    prompt:`Check only concrete factual promises (including visual or implied ones), safety, rights, privacy, actual brand mandates, timing, production needs and measurement. The creative director owns the concept. No ranking, taste judgement, compulsory CTA, sales test or recommendation to publish. Obvious fiction is not a factual promise. Do not mistake the situation for evidence. Give every concrete claim once, evidenceRef null. A missing proof is not a contradiction. Missing permissions for future shoots are production_check. Illustrative motion can use the available motion tools without a shoot. A synthetic scene cannot verify real performance, customer experience or an actual product demonstration. A specific real violation needs a concrete reason and the smallest remedy. Only report client_approval for a stated requirement. No opinion on style or artistic quality. A non-sales reaction is valid. Return checks once each, including absent concerns: ${IDEA_CHECKS.join(", ")}. ${CALENDAR_INSTRUCTIONS}`,
    input:{business:work.input.business,...creativeProduction(ctx.production ?? work.input.production),offers:work.input.offers,operatingRules:ctx.operatingRules,
      days:planningDays(ctx.week),commission,situation,concept},
  })
  if(validate(report).length) throw Error("MODEL_CONTRACT: incomplete concept check")
  const [row]=buildIdeaBank({brandId:ctx.brandId,by:"team",at:new Date().toISOString(),explorationId:work.id,
    clientApprovalRequired:report.findings.some(f=>f.reason==="client_approval"),
    directions:[{key,coreThought:concept}],reviews:[{ key,checks:report.checks,findings:report.findings,
      components:{insight:null,product:null,moment:null,audience:null,frame:concept,cta:null,
        measurement:commission.signal,claims:report.claims}, insightBasis:null,measurementScope:"idea",
      strategy:{priority:"use",purpose:commission.purpose,rationale:commission.reaction},
      signals:[],revisitOn:null }]})
  return row!
}
