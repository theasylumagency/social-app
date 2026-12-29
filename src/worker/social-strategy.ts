import { requireChannelStudy } from "../infrastructure/postgres/channel-study"
import { adviseStrategy, completeCouncilProse, DIRECTOR_PROMPT, directorSchema, REVISION_PROMPT } from "../blueprints/social/strategy/council"
import { hasDraftSubscription, freeGrant } from "../infrastructure/postgres/studio-access"
import { creativeProduction } from "../blueprints/social/weekly-planning/production"
import { productionForWeek } from "../infrastructure/postgres/weekly-video-store"
import { currentWeek } from "../application/dashboard/model"
import { accountModes, modelWeeks } from "../blueprints/social/strategy/small-account"
import { attachLanguageEvidence, languageEvidence, currentProposal } from "../blueprints/social/strategy/language"
import { commercialContext } from "../blueprints/social/brand-discovery/commercial"
import type { Pool } from "pg"
import { claimStrategy, readPrivatePlanningReviews } from "../infrastructure/postgres/social-strategy-store"
import { inspectSocialPresence } from "../application/social-strategy/reconnaissance"
import { operatingStrategySchema, STRATEGY_SCHEMA, validateStrategyProposal, type SocialStrategyProposal } from "../blueprints/social/strategy/model"
import { strategyPrompt } from "../blueprints/social/strategy/prompt"
import { STUDY_STRATEGY_PROMPT } from "../blueprints/social/study/prompts"
import { createBrandReasoner } from "../infrastructure/models/brand-reasoning"
import { modelFailure, studyModel, OPERATOR_LEASE_MS, DEFAULT_ROLE_MODEL } from "../infrastructure/models/runtime-policy"

/** The short study brings its own buyers and competitors. It has no weekly plan,
 * communication profiles or envelope, so the paid prompt does not apply to it. */
export type StudyStrategyInput = { input: Record<string, unknown>; social: readonly string[] }
export async function runSocialStrategy(pool: Pool, ownerId: string, id: string, study?: StudyStrategyInput) {
  const claim = await claimStrategy(pool, ownerId, id)
  if (!claim) return
  const { strategy: s, token } = claim
  const p = structuredClone(s.payload)
  try {
    const state = freeGrant() ? null : await requireChannelStudy(pool,ownerId,s.brandId,s)
    const active = state?.report.active
    const schema = active ? operatingStrategySchema(active) : STRATEGY_SCHEMA
    if (!p.sources) {
      const accounts = state ? { rows:state.accounts.map(a => ({ profile_url:a.url })) } : await pool.query<{ profile_url: string | null }>(`SELECT profile_url FROM social_publishing_accounts WHERE brand_id=$1
        UNION SELECT jsonb_array_elements_text(coalesce(known.accounts,'[]'::jsonb)) FROM (
          SELECT ss.content#>'{data,knowledge,identitySocialAccounts}' AS accounts FROM ingestion_runs r
          JOIN source_snapshots ss ON ss.id=r.snapshot_id WHERE r.brand_id=$1 ORDER BY r.completed_at DESC,r.id DESC LIMIT 1
        ) known`, [s.brandId])
      p.sources = await inspectSocialPresence(p.basis, [...accounts.rows.flatMap((a) => a.profile_url ? [a.profile_url] : []), ...(study?.social ?? [])])
      if (active) p.sources = p.sources.filter(source => active.some(channel => channel === source.channel))
      const saved = await pool.query("UPDATE social_strategies SET payload=$3::jsonb WHERE id=$1 AND lease_token=$2 AND lease_until>now()", [id, token, JSON.stringify(p)])
      if (!saved.rowCount) return
    }
    const reason = createBrandReasoner(async (run) => { await pool.query("INSERT INTO social_strategy_model_runs(id,strategy_id,payload) VALUES($1,$2,$3::jsonb)", [run.id, id, JSON.stringify(run)]) }, study ? studyModel("strategy") : { model: process.env.OPENAI_PLANNING_MODEL?.trim() || DEFAULT_ROLE_MODEL, reasoningEffort: "low" })
    const weeks = await readPrivatePlanningReviews(pool, ownerId, s.brandId)
    const languages = languageEvidence(p.sources, weeks, p.basis.payload.input.language)
    const socialSources = p.sources.map(({ channel,url,capturedAt,text,availability }) => ({ channel,url,capturedAt,text,availability }))
    const production = study ? undefined : await productionForWeek(pool, ownerId, s.brandId, currentWeek())
    const week = currentWeek()
    const context = {
      ...creativeProduction(production),
      ...(state ? { active, channelResearch:state.report.reports.filter(report => report.connected) } : {}),
      ...(p.basis.payload.ownerResponses ? {ownerResponses:p.basis.payload.ownerResponses} : {}),
      ...(p.basis.payload.marketReview ? {marketReview:p.basis.payload.marketReview} : {}),
      ...commercialContext(p.basis.payload), brand: p.basis.payload.understanding,
      audiences: p.basis.payload.landscape, envelope: p.basis.payload.envelope, socialSources,
      languageEvidence: languages, accountModes: accountModes(weeks, languages, week).filter(row => !active || active.some(channel => channel === row.channel)),
      evidence: modelWeeks(weeks), week,
    }
    // A checkpoint is conditional on the same live lease, owner, and paid brand.
    // No stale callback may write to a rolled-back or reassigned job.
    const checkpoint = async () => {
      if (!await hasDraftSubscription(pool, ownerId, s.brandId)) throw Error("MODEL_LOST_LEASE")
      if (state) await requireChannelStudy(pool,ownerId,s.brandId,s)
      const saved = await pool.query(`UPDATE social_strategies SET payload=$3::jsonb,
        lease_until=now()+($4*interval '1 millisecond'), updated_at=now()
        WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND status='running'
          AND brand_id=$5 AND owner_user_id=$6`,
        [id,token,JSON.stringify(p),OPERATOR_LEASE_MS,s.brandId,ownerId])
      if (!saved.rowCount) throw Error("MODEL_LOST_LEASE")
    }
    const council = study ? undefined : p.council
    const growth = council && await adviseStrategy(reason, council, context, checkpoint, active)
    const proposed = await reason<SocialStrategyProposal & {weeklyGoal?: string; spend?: string; reviewWhen?: string; revisionSummary?: string}>({
      step: "social_strategy", ...(study ? { version: "study-strategy-v3", prompt: STUDY_STRATEGY_PROMPT } : {
        version: council?.clarification ? "strategic-director-revision-v1" : council ? "strategic-director-v1" : "social-strategy-v6", prompt: strategyPrompt(active) +
          "\nWhen motion is available, consider where video advances the objective. Leave individual dates, volume and execution to the channel specialists." +
          (council ? "\n" + DIRECTOR_PROMPT : "") + (council?.clarification ? "\n" + REVISION_PROMPT : "")
      }),
      input: study ? { ...study.input, socialSources: socialSources.map(s => ({ ...s, text: s.text.slice(0, 4000) })) } : {
        ...context, previousProposal: currentProposal(p.previousProposal), revisionReason: p.reason,
        founderComment: p.comment, ...(council ? {council} : {}),
      },
      schema: council ? directorSchema(schema, !!council.clarification) : schema,
      validate: value => {
        const proposal = value as SocialStrategyProposal & Record<string, unknown>
        return [...validateStrategyProposal(proposal, p.sources!, active), ...completeCouncilProse([
          proposal.weeklyGoal,proposal.spend,proposal.reviewWhen,
        ])]
      },
    })
    const {weeklyGoal, spend, reviewWhen, revisionSummary, ...proposal} = proposed
    if (council && growth && weeklyGoal && spend && reviewWhen) {
      council.decision = {spend,reviewWhen,...(revisionSummary?{revisionSummary}:{})}
      proposal.weeklyBrief = {week, goal:weeklyGoal, audience:growth.audience, byChannel:growth.byChannel}
    }
    if (state) await requireChannelStudy(pool,ownerId,s.brandId,s)
    p.proposal = attachLanguageEvidence(proposal, languages)
    await pool.query("UPDATE social_strategies SET status='proposed',payload=$3::jsonb,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND lease_until>now()", [id, token, JSON.stringify(p)])
  } catch (error) {
    console.error("Social strategy failed", { id, ...modelFailure(error) })
    await pool.query("UPDATE social_strategies SET status='failed',lease_token=NULL,lease_until=NULL,error=$3,updated_at=now() WHERE id=$1 AND lease_token=$2", [id, token, "რეკომენდაციის მომზადება დროებით შეწყდა. შენახული კვლევიდან შეგიძლიათ ხელახლა სცადოთ."])
  }
}
