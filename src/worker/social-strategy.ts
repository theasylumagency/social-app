import { requireChannelStudy } from "../infrastructure/postgres/channel-study"
import {
  adviseStrategy, BRAND_MEMORY_RULES, brandMemoryIssues, CLARIFICATION_RULES, completeCouncilProse,
  DIRECTOR_PROMPT, directorMarketKeys, directorSchema, marketPriorityIssues, REVISION_PROMPT, weeklyGoalIssues,
  consultationScope, SELLER_CHOICE, withBrandMemory, type StrategyCouncil,
} from "../blueprints/social/strategy/council"
import { hasDraftSubscription, freeGrant } from "../infrastructure/postgres/studio-access"
import { creativeProduction } from "../blueprints/social/weekly-planning/production"
import { privateNoteIssues } from "../blueprints/social/weekly-planning/validation"
import { productionForWeek } from "../infrastructure/postgres/weekly-video-store"
import { currentWeek } from "../application/dashboard/model"
import { accountModes, modelWeeks } from "../blueprints/social/strategy/small-account"
import { attachLanguageEvidence, languageEvidence, currentProposal } from "../blueprints/social/strategy/language"
import { compactCommercial, compileBrandKnowledge, strategyBrand } from "../blueprints/social/brand-discovery/knowledge"
import type { DiscoveryPayload } from "../blueprints/social/brand-discovery/model"
import { privateBrandText } from "../blueprints/social/shared-reference"
import type { Pool } from "pg"
import { claimStrategy, readPrivatePlanningReviews } from "../infrastructure/postgres/social-strategy-store"
import { inspectSocialPresence } from "../application/social-strategy/reconnaissance"
import { operatingStrategySchema, STRATEGY_SCHEMA, validateStrategyProposal, type ReconSource, type SocialStrategyProposal } from "../blueprints/social/strategy/model"
import { withMarketInquiry, type Recommendation, type ResearchReturn } from "../blueprints/social/strategy/follow-up"
import { INQUIRY_OPTION, INQUIRY_RETURN, strategyPrompt } from "../blueprints/social/strategy/prompt"
import { STUDY_STRATEGY_PROMPT } from "../blueprints/social/study/prompts"
import { contextLoader } from "../infrastructure/postgres/team-context-cache"
import { createTeamReasoner } from "../infrastructure/postgres/team-reasoner"
import { createBrandReasoner, type BrandModelCall, type BrandModelRun, type BrandReasoner } from "../infrastructure/models/brand-reasoning"
import { modelFailure, studyModel, OPERATOR_LEASE_MS, DEFAULT_ROLE_MODEL } from "../infrastructure/models/runtime-policy"

import { researchDesk } from "../infrastructure/postgres/audience-research"
import type { ResearchDesk } from "../blueprints/social/strategy/growth"

type DirectorInput = {
  desk?: ResearchDesk | undefined
  context: Record<string, unknown>
  council: StrategyCouncil
  sources: ReconSource[]
  active?: readonly string[] | undefined
  week: string
  checkpoint: () => Promise<void>
  previousProposal?: SocialStrategyProposal | null
  revisionReason?: string | null
  founderComment?: string | null
  /** Additional private statements for quote checks only, never prompt input. */
  ownerStatements?: readonly string[]
  publicReason?: BrandReasoner
}

/** The worker and an isolated replay use the same council and director.
 * Only the caller persists checkpoints, attaches language evidence and saves. */
export async function proposeDirectorRecommendation(reason: BrandReasoner, input: DirectorInput): Promise<SocialStrategyProposal> {
  const { council, sources, active, week, checkpoint } = input
  const context: Record<string, unknown> = {...input.context, week}
  // Production briefs include creative instructions and do not define the goal.
  delete context.motion
  const schema = active ? operatingStrategySchema(active) : STRATEGY_SCHEMA
  const fresh = council.clarification?.freshAssessment === true
  if (fresh && (input.previousProposal || input.founderComment || input.revisionReason || council.clarification?.directorBrief || council.clarification?.previousDecision)) throw Error("Mixed strategy inputs")
  const revised = !!council.clarification && !fresh
  const marketKeys = directorMarketKeys(context.marketReview)
  const version = revised ? "strategic-director-revision-v7" : fresh ? "strategic-director-fresh-v6" : "strategic-director-v7"
  const notes = [input.founderComment ?? "", ...(input.ownerStatements ?? []),
    ...(council.clarification?.notes.map(note => note.statement) ?? [])]
  const growth = await adviseStrategy(reason, council, context, checkpoint, active, notes, input.desk)
  const advice = {...council}
  delete advice.investigation
  // Old checkpoints remain readable without introducing a consultant's
  // recommendation into a fresh assessment or a routine revision.
  if (!consultationScope(council)) {
    delete advice.brand
    if (advice.clarification?.brandConsultation) {
      advice.clarification = {...advice.clarification}
      delete advice.clarification.brandConsultation
    }
  }
  const decide = (followUp?:ResearchReturn) => reason<Recommendation>({
    step: "social_strategy", version: followUp ? "strategic-director-inquiry-v2" : version,
    prompt: [strategyPrompt(active, true, !!marketKeys.length), DIRECTOR_PROMPT,
      revised ? REVISION_PROMPT : fresh ? CLARIFICATION_RULES : "",
      followUp ? INQUIRY_RETURN : marketKeys.length ? INQUIRY_OPTION : ""].filter(Boolean).join("\n"),
    input: { ...context, previousProposal: currentProposal(input.previousProposal),
      revisionReason: input.revisionReason, founderComment: input.founderComment, council:advice,
      ...(followUp ? {followUp} : {}) },
    schema: directorSchema(schema, revised, marketKeys, !followUp),
    validate: value => {
      const proposal = value as Recommendation
      return [...validateStrategyProposal(proposal, sources, active), ...weeklyGoalIssues(proposal.weeklyGoal),
        ...privateNoteIssues(proposal.weeklyGoal, notes),
        ...brandMemoryIssues(proposal.brandMemory, notes),
        ...marketPriorityIssues(proposal.marketPriority, marketKeys, notes,
          [proposal.rationale, proposal.weeklyGoal, proposal.revisionSummary ?? ""]),
        ...completeCouncilProse([proposal.spend, proposal.reviewWhen])]
    },
  })
  const proposed = await withMarketInquiry({council,checkpoint,decide,notes,keys:marketKeys,
    publicReason:input.publicReason ?? reason,
    hasInitiative:!!(context.marketReview as DiscoveryPayload["marketReview"])?.initiative})
  const {weeklyGoal, spend, reviewWhen, revisionSummary, marketPriority, ...proposal} = proposed
  delete proposal.inquiry
  council.decision = {spend, reviewWhen, ...(revisionSummary ? {revisionSummary} : {}),
    ...(marketKeys.length && marketPriority ? {marketPriority} : {})}
  // Only the outcome and growth's original audience selections travel onward.
  proposal.weeklyBrief = {week, goal:weeklyGoal, audience:growth.audience,
    byChannel:growth.byChannel.map(({channel, audience}) => ({channel, audience}))}
  return proposal
}

/** The short study brings its own buyers and competitors. It has no weekly plan,
 * communication profiles or envelope, so the paid prompt does not apply to it. */
export type StudyStrategyInput = { input: Record<string, unknown>; social: readonly string[] }

function ownerStatements(payload: DiscoveryPayload) {
  return privateBrandText(payload).filter((note): note is string => !!note)
}

/** A paid job without the council makes the same choice in its existing call.
 * Keep the short study and legacy dossiers on their original contracts. */
export function strategyCall(input: Record<string, unknown>, sources: ReconSource[], active: readonly string[] | undefined,
  study: boolean, payload: DiscoveryPayload, comment: string): BrandModelCall {
  const assess = !study && !!payload.understanding?.experience?.length
  const schema = active ? operatingStrategySchema(active) : STRATEGY_SCHEMA
  return {
    step: "social_strategy", input,
    version: study ? "study-strategy-v3" : assess ? "social-strategy-v8" : "social-strategy-v6",
    prompt: study ? STUDY_STRATEGY_PROMPT : strategyPrompt(active, assess) +
      "\nWhen motion is available, consider where video advances the objective. Leave individual dates, volume and execution to the channel specialists." +
      (assess ? "\n" + SELLER_CHOICE + "\n" + BRAND_MEMORY_RULES +
        "\nWeigh the strongest alternative and decide whether to recommend a target for owner review. Explain the choice or deferral in rationale." : ""),
    schema: assess ? withBrandMemory(schema) : schema,
    validate: value => {
      const proposal = value as SocialStrategyProposal
      const issues = validateStrategyProposal(proposal, sources, active)
      if (assess) issues.push(...brandMemoryIssues(proposal.brandMemory, [comment, ...ownerStatements(payload)]))
      return issues
    },
  }
}

export async function runSocialStrategy(pool: Pool, ownerId: string, id: string, study?: StudyStrategyInput) {
  const claim = await claimStrategy(pool, ownerId, id)
  if (!claim) return
  const { strategy: s, token } = claim
  const p = structuredClone(s.payload)
  try {
    const state = freeGrant() ? null : await requireChannelStudy(pool,ownerId,s.brandId,s)
    const active = state?.report.active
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
    const weeks = await readPrivatePlanningReviews(pool, ownerId, s.brandId, p.basis.sessionId)
    const record = async (run:BrandModelRun) => {
      try {
        await pool.query("INSERT INTO social_strategy_model_runs(id,strategy_id,payload) VALUES($1,$2,$3::jsonb)", [run.id,id,JSON.stringify(run)])
      } catch (cause) {
        // A ledger failure is never an optional provider outage.
        throw Error("Strategy usage write failed", {cause})
      }
    }
    const reason = createTeamReasoner(pool, ownerId, record, study ? studyModel("strategy") : {
      model: process.env.OPENAI_PLANNING_MODEL?.trim() || DEFAULT_ROLE_MODEL, reasoningEffort: "low",
      teamContext: contextLoader(pool,ownerId,s.brandId,{basis:p.basis,channels:state?.report,active}),
    }, {study:p.basis.payload,evidence:weeks})
    const languages = languageEvidence(p.sources, weeks, p.basis.payload.input.language)
    const socialSources = p.sources.map(({ channel,url,capturedAt,text,availability }) => ({ channel,url,capturedAt,text,availability }))
    const week = currentWeek()
    const production = study || p.council ? undefined : await productionForWeek(pool, ownerId, s.brandId, week)
    const context = {
      ...creativeProduction(production),
      ...(state ? { active, channelResearch:state.report.reports.filter(report => report.connected) } : {}),
      ...(p.basis.payload.ownerResponses ? {ownerResponses:p.basis.payload.ownerResponses} : {}),
      ...(p.basis.payload.marketReview ? {marketReview:p.basis.payload.marketReview} : {}),
      ...compactCommercial(p.basis.payload), brandKnowledge:compileBrandKnowledge(p.basis.payload), brand: strategyBrand(p.basis.payload),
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
    const desk = council && !freeGrant() && active?.some(c=>c==="facebook"||c==="instagram")
      ? await researchDesk(pool,ownerId,s.brandId,id).catch(()=>undefined) : undefined
    const proposal = council
      ? await proposeDirectorRecommendation(reason, {context, council, sources:p.sources, active, week, checkpoint, desk,
          // A single independent lookup, with the same ledger and no directory,
          // assistant, private cache prefix or automatic paid retry.
          publicReason:createBrandReasoner(record,{model:process.env.OPENAI_BRAND_MODEL?.trim() || DEFAULT_ROLE_MODEL,
            reasoningEffort:"low", singleAttempt:true}),
          ownerStatements:ownerStatements(p.basis.payload), previousProposal:p.previousProposal, revisionReason:p.reason, founderComment:p.comment})
      : await reason<SocialStrategyProposal>(strategyCall(study
          ? { ...study.input, socialSources: socialSources.map(s => ({ ...s, text: s.text.slice(0, 4000) })) }
          : { ...context, previousProposal: currentProposal(p.previousProposal), revisionReason: p.reason, founderComment: p.comment },
          p.sources, active, !!study, p.basis.payload, p.comment))
    if (state) await requireChannelStudy(pool,ownerId,s.brandId,s)
    p.proposal = attachLanguageEvidence(proposal, languages)
    const completed=await pool.query("UPDATE social_strategies SET status='proposed',payload=$3::jsonb,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND lease_until>now()", [id, token, JSON.stringify(p)])
    if(completed.rowCount && desk)await desk.save().catch(()=>console.warn("Audience question unavailable. Strategy preserved."))
  } catch (error) {
    console.error("Social strategy failed", { id, ...modelFailure(error) })
    await pool.query("UPDATE social_strategies SET status='failed',lease_token=NULL,lease_until=NULL,error=$3,updated_at=now() WHERE id=$1 AND lease_token=$2", [id, token, "რეკომენდაციის მომზადება დროებით შეწყდა. შენახული კვლევიდან შეგიძლიათ ხელახლა სცადოთ."])
  }
}
