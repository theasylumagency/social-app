import { weeklyContext } from "../infrastructure/postgres/team-context-cache"
import { confirmedBasis } from "../infrastructure/postgres/outline-sources"
import { refreshSources } from "../application/weekly-planning/source-refresh"
import { weeklyAssistantScope } from "../application/team/shared-assistant"
import { productionForWeek } from "../infrastructure/postgres/weekly-video-store"
import { freeGrant } from "../infrastructure/postgres/studio-access"
import { hasDraftSubscription as hasSubscription } from "../infrastructure/postgres/studio-access"
import { DEFAULT_ROLE_MODEL, MODEL_STAGE_RESERVE_MS, OPERATOR_WORKER_BUDGET_MS, modelFailure } from "../infrastructure/models/runtime-policy"
import type { Pool } from "pg"
import { advanceWeeklyPlanning } from "../application/weekly-planning/advance"
import { createTeamReasoner } from "../infrastructure/postgres/team-reasoner"
import { claimPlanningRun, failPlanningStep, finishPlanningStep, saveSourceRefresh, recordPlanningModelRun } from "../infrastructure/postgres/weekly-planning-store"

export async function runWeeklyPlanning(pool: Pool, ownerId: string, id: string, budgetMs = OPERATOR_WORKER_BUDGET_MS) {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline - MODEL_STAGE_RESERVE_MS) {
    if (!await hasSubscription(pool, ownerId)) return
    const claim = await claimPlanningRun(pool, ownerId, id)
    if (!claim) return
    try {
      const paid = !freeGrant()
      if (paid && claim.run.step==="objective" && !claim.run.payload.sourceRefresh) {
        const basis = await confirmedBasis(pool,claim.run)
        const report = await refreshSources(basis,new Date().toISOString())
        if (!await saveSourceRefresh(pool,claim.run,claim.token,report)) return
        claim.run.payload.sourceRefresh=report
      }
      const production = paid && await productionForWeek(pool,ownerId,claim.run.brandId,claim.run.week)
      if (production) claim.run.payload.production = production
      const scope = paid ? weeklyAssistantScope(claim.run.payload, async () =>
        (await confirmedBasis(pool,claim.run)).payload) : undefined
      const reason = createTeamReasoner(pool,ownerId,run=>recordPlanningModelRun(pool,id,run),{
        teamContext:paid ? weeklyContext(pool,claim.run) : undefined,
        model: process.env.OPENAI_PLANNING_MODEL?.trim() || process.env.OPENAI_BRAND_MODEL?.trim() || DEFAULT_ROLE_MODEL,
        ...(claim.run.payload.founderPosts ? { reasoningEffort:"low" } : {}),
      },scope)
      const next = await advanceWeeklyPlanning(claim.run,reason)
      if (!await finishPlanningStep(pool, claim.run, claim.token, next.payload, next.step)) return
      if (next.step === "ready") return
    } catch (error) {
      const message = error instanceof Error ? error.message : ""
      console.error("Weekly planning stage failed", { runId: id, step: claim.run.step, ...modelFailure(error) })
      await failPlanningStep(pool, claim.run, claim.token, message.startsWith("MODEL_CONTRACT") ? "ამ ეტაპის შედეგმა ხარისხის შემოწმება ვერ გაიარა. შენახული ეტაპებიდან შეგვიძლია ხელახლა გავაგრძელოთ." : "გეგმის მომზადება დროებით შეწყდა. უკვე დასრულებული ეტაპები შენახულია; ხელახლა ცდა აქედან გააგრძელებს.")
      return
    }
  }
}
