import type { Pool } from "pg"
import type { DiscoverySession } from "../blueprints/social/brand-discovery/model"
import type { SocialStrategyProposal } from "../blueprints/social/strategy/model"
import type { StudyWork } from "../blueprints/social/study/model"
import { describeBuyers, editStudy, researchMarket, strategyInput, writeSample } from "../application/short-study/steps"
import { recordDiscoveryModelRun } from "../infrastructure/postgres/brand-discovery-store"
import { createBrandReasoner } from "../infrastructure/models/brand-reasoning"
import { directPresentation, sourcePresentation } from "../blueprints/social/brand-discovery/presentation"
import { modelFailure, studyModel, type StudyStage } from "../infrastructure/models/runtime-policy"
import type { StudyStrategyInput } from "./social-strategy"

export type ShortStudyJob = {
  session: DiscoverySession
  topic: string
  ownerComparisons?: string
  voice: "formal" | "informal" | ""
  work: StudyWork
  /** Renews the lease and names the stage. Throws once another attempt owns the study. */
  touch: (stage: string) => Promise<void>
  save: (work: StudyWork) => Promise<void>
  propose: (study: StudyStrategyInput) => Promise<SocialStrategyProposal>
}

/** Five paid stages after the site has been read. Each result is saved before the
 * next request, so a retry pays only for what is missing. */
export async function runShortStudy(pool: Pool, { session, topic, voice, ownerComparisons, work, touch, save, propose }: ShortStudyJob, now = new Date()) {
  const { payload } = session
  const model = (stage: StudyStage) => createBrandReasoner(run => recordDiscoveryModelRun(pool, session, run), studyModel(stage))
  let { market, buyers, sample } = work
  if (market === undefined) {
    await touch("market")
    // Competitors enrich the study. A failed search must not cost the owner the rest of it.
    market = await researchMarket(payload, model("market"), now, ownerComparisons).catch(() => null)
    await save({ market })
  }
  if (!buyers) {
    await touch("buyer")
    buyers = await describeBuyers(payload, market, model("buyers"))
    await save({ buyers })
  }
  await touch("strategy")
  const strategy = await propose({ input: strategyInput(payload, market, buyers, now), social: market?.social ?? [] })
  if (!sample) {
    await touch("post")
    sample = await writeSample(payload, market, buyers, strategy, topic, voice, model("post"), now)
    await save({ sample })
  }
  if (!work.edited) {
    await touch("polish")
    // The draft already passed its own checks. An editor who fails leaves it as it is.
    const edited = await editStudy(payload, market, buyers, sample, model("editor")).catch(() => null)
    if (edited) ({ buyers, sample } = edited)
    await save({ buyers, sample, edited: true })
  }
  return { market, buyers, sample, strategy }
}


/** New free intake stops after the diagnosis. No strategy, editorial plan,
 * sample or channel permission is created. The paid worker later resumes the
 * unmodified discovery session at audiences and performs its own full review. */
export async function runDiagnosis(pool: Pool, { session, ownerComparisons, work, touch, save }: Pick<ShortStudyJob, "session" | "ownerComparisons" | "work" | "touch" | "save">, now = new Date()) {
  const { payload } = session
  const model = (stage: StudyStage) => createBrandReasoner(run => recordDiscoveryModelRun(pool, session, run), studyModel(stage))
  let { market, buyers, presentation } = work
  if (market === undefined) {
    await touch("market")
    market = await researchMarket(payload, model("market"), now, ownerComparisons).catch(error => {
      if (["unknown","lost_lease"].includes(modelFailure(error).kind)) throw error
      return null
    })
    await save({ market })
  }
  if (!buyers) {
    await touch("buyer")
    buyers = await describeBuyers(payload, market, model("buyers"))
    await save({ buyers })
  }
  if (!presentation) {
    await touch("presentation")
    const study = { ...payload, marketReview: market ? { checkedAt: market.searchedAt, local: market.competitors, international: [] } : null }
    presentation = await directPresentation(study, session.revision, now.toISOString(), model("reading"), buyers).catch(error => {
      if (["unknown","lost_lease"].includes(modelFailure(error).kind)) throw error
      return sourcePresentation(study, session.revision, now.toISOString())
    })
    await save({ presentation })
  }
  return { presentation, competitors: market?.competitors ?? [] }
}
