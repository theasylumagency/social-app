import { createBrandReasoner } from "../infrastructure/models/brand-reasoning"
import { directPresentation, sourcePresentation } from "../blueprints/social/brand-discovery/presentation"
import { researchChannels, researchScope } from '../infrastructure/postgres/channel-study'
import { currentMarket } from "../application/brand-discovery/study-reuse"
import type { StudyCompetitor } from "../blueprints/social/study/model"
import { studioBrand, freeGrant } from "../infrastructure/postgres/studio-access"
import { ownerCorrection } from "../infrastructure/postgres/brand-materials-store"
import { hasDraftSubscription as hasSubscription } from "../infrastructure/postgres/studio-access"
import { DEFAULT_ROLE_MODEL, MODEL_STAGE_RESERVE_MS, OPERATOR_WORKER_BUDGET_MS, modelFailure } from "../infrastructure/models/runtime-policy"
import type { Pool } from "pg"
import type { DiscoveryStep } from "../blueprints/social/brand-discovery/model"
import { advanceDiscovery } from "../application/brand-discovery/advance"
import { createTeamReasoner } from "../infrastructure/postgres/team-reasoner"
import { captureBrandWebsite } from "../infrastructure/web/website-discovery"
import { readDiscovery, claimDiscovery, finishDiscoveryStep, failDiscoveryStep, recordDiscoveryModelRun } from "../infrastructure/postgres/brand-discovery-store"

export function discoveryErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ""
  if (modelFailure(error).kind==="timeout") return "ამ ეტაპის პასუხს დროულად ვერ მივიღეთ. წინა ეტაპები შენახულია. გაგრძელებისას მხოლოდ შეჩერებულ ნაწილს გავიმეორებთ."
  if (message === "SOURCE_UNAVAILABLE") return "ვებსაიტი ვერ წავიკითხეთ. დაამატეთ ბიზნესის აღწერა ან გადაამოწმეთ მისამართი და სცადეთ ხელახლა."
  if (message === "AI_ANALYSIS_UNAVAILABLE") return "ბრენდის ღრმა ანალიზი დროებით მიუწვდომელია. თქვენი ინფორმაცია შენახულია; სცადეთ მოგვიანებით."
  if (message.startsWith("MODEL_CONTRACT")) return "მიღებული ანალიზი ხარისხის შემოწმებას ვერ აკმაყოფილებდა. დაუზუსტებელ შედეგს არ ვინახავთ დასრულებულად. შეგიძლიათ იგივე ეტაპი ხელახლა გაუშვათ."
  return "ეს ეტაპი ვერ დასრულდა. უკვე დამუშავებული ინფორმაცია შენახულია — ხელახალი ცდა აქედან გააგრძელებს."
}

/** Durable leases fence stale workers. Each stage is persisted before continuing.
 * A free study stops before a named stage. The same session continues after payment. */
export type DiscoveryRun = { until?: DiscoveryStep; model?: string; reasoningEffort?: "low" | "medium" }
export async function runBrandDiscovery(pool: Pool, ownerId: string, id: string, budgetMs = OPERATOR_WORKER_BUDGET_MS, { until, ...models }: DiscoveryRun = {}): Promise<void> {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline - MODEL_STAGE_RESERVE_MS) {
    if (!await hasSubscription(pool, ownerId)) return
    const before = await readDiscovery(pool,ownerId,id)
    if (!before || before.step===until) return
    // An open cabinet and the background sweeper can both see a paused free session.
    // Only an explicit start for the current account set may advance that session.
    if (!freeGrant() && before.brandId) {
      if (studioBrand()) {
        const intent=before.payload.paidResearch
        if (!intent?.active.length || intent.key!==(await researchScope(pool,ownerId,before.brandId)).key) return
      } else if (before.payload.paidResearch || (await pool.query(
        "SELECT 1 FROM free_studies WHERE owner_id=$1 AND brand_id=$2 AND input#>>'{flow,id}'=$3",
        [ownerId,before.brandId,id])).rowCount) return
    }
    const claim = await claimDiscovery(pool, ownerId, id)
    if (!claim) return
    const { session, token } = claim
    try {
      const paid = !!session.brandId && studioBrand()===session.brandId && !freeGrant()
      const options = paid ? {extendedStudy:true,model: process.env.OPENAI_BRAND_MODEL?.trim() || DEFAULT_ROLE_MODEL, ...models} : models
      const reason = paid ? createTeamReasoner(pool, ownerId, run => recordDiscoveryModelRun(pool, session, run), options, {study:session.payload})
        : createBrandReasoner(run => recordDiscoveryModelRun(pool, session, run), options)
      if (paid && session.brandId) {
        const research=session.payload.paidResearch
        if (!research?.active.length || research.key!==(await researchScope(pool,ownerId,session.brandId)).key)
          throw Error("Research selection changed")
        if (session.step==="audiences" && session.payload.marketReview!==undefined && research.status!=="ready") {
          // Persist the independent findings before audience profiling. A later
          // presentation failure cannot resubmit completed specialist work.
          const channels={}
          const reports=await researchChannels(pool,ownerId,session.brandId,session,reason,channels)
          const researchMemo={...session.payload.researchMemo,channels}
          delete researchMemo.previous
          if (!await finishDiscoveryStep(pool,session,token,{...session.payload,paidResearch:reports,researchMemo},"audiences")) return
          continue
        }
      }
      const next = await advanceDiscovery(session, {
        capture: captureBrandWebsite,
        ...(session.brandId && session.step === "sources" ? {
          correction: await ownerCorrection(pool, ownerId, session.brandId),
        } : {}),
        researchDecisions: true,
        reason,
        ...(paid ? {
          present: async (payload, revision, at) => {
            try {
              return await directPresentation(payload, revision, at, reason)
            } catch (error) {
              const { kind } = modelFailure(error)
              // Never hide a failed usage write, lost lease or programming error.
              if (kind === "lost_lease" || (kind === "unknown" && !(error instanceof Error && error.message === "AI_ANALYSIS_UNAVAILABLE"))) throw error
              console.warn("Director unavailable, retaining the verified research", { kind })
              return sourcePresentation(payload, revision, at)
            }
          },
          market: async (payload,at)=>{
          // A new paid cycle starts with the owner's sources, not the
          // competitor suggestions generated during an earlier free trial.
          const prior=await pool.query<{leads:StudyCompetitor[] | null; hint:unknown}>(`
            SELECT coalesce(result->'competitors',result#>'{short,competitors}') AS leads,
                   input->'ownerComparisons' AS hint
            FROM free_studies WHERE owner_id=$1 AND brand_id=$2 AND status='ready'
              AND NOT EXISTS (SELECT 1 FROM brand_discovery_events WHERE session_id=$3 AND kind='studio-fresh')`,
            [ownerId,session.brandId,session.id])
          const {leads,hint}=prior.rows[0]??{}
          const analyst=createTeamReasoner(pool, ownerId, run=>recordDiscoveryModelRun(pool,session,run),{model:process.env.OPENAI_BRAND_MODEL?.trim()||DEFAULT_ROLE_MODEL,reasoningEffort:"low"},{study:session.payload})
          return currentMarket(session,payload,analyst,Array.isArray(leads)?leads:[],at,hint).catch(e=>{
            // A missing lookup cannot authorize unsupported comparisons. A ledger
            // failure is not a lookup failure and must stay visible to the worker.
            if(modelFailure(e).kind==="unknown")throw e
            return null
          })
        }} : {}),
      })
      if (!await finishDiscoveryStep(pool, session, token, next.payload, next.step) || next.step === "ready") return
    } catch (error) {
      // Provider responses, credentials and source material never enter user-visible errors.
      console.error("Brand discovery stage failed", { sessionId: id, step: session.step, ...modelFailure(error) })
      await failDiscoveryStep(pool, session, token, discoveryErrorMessage(error))
      return
    }
  }
}
