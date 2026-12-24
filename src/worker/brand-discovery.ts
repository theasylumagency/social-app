import { hasDraftSubscription as hasSubscription } from "../infrastructure/postgres/studio-access"
import { MODEL_STAGE_RESERVE_MS, OPERATOR_WORKER_BUDGET_MS, modelFailure } from "../infrastructure/models/runtime-policy"
import type { Pool } from "pg"
import type { DiscoveryStep } from "../blueprints/social/brand-discovery/model"
import { advanceDiscovery } from "../application/brand-discovery/advance"
import { createBrandReasoner } from "../infrastructure/models/brand-reasoning"
import { captureBrandWebsite } from "../infrastructure/web/website-discovery"
import { readDiscovery, claimDiscovery, finishDiscoveryStep, failDiscoveryStep, recordDiscoveryModelRun } from "../infrastructure/postgres/brand-discovery-store"

export function discoveryErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ""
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
    if (until && (await readDiscovery(pool, ownerId, id))?.step === until) return
    const claim = await claimDiscovery(pool, ownerId, id)
    if (!claim) return
    const { session, token } = claim
    try {
      const next = await advanceDiscovery(session, {
        capture: captureBrandWebsite,
        researchDecisions: true,
        reason: createBrandReasoner((run) => recordDiscoveryModelRun(pool, session, run), models),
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
