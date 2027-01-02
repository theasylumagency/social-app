import { regularFeedPilot } from "../../blueprints/social/regular-feed"
import { planningSummary } from "./desk-context"
import { PRODUCTION_GUIDANCE } from "./production"
import { creativeJob } from "../../blueprints/social/creative/team"
import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import { ACCOUNT_RULES } from "../../blueprints/social/strategy/small-account"
import { SCHEDULE_CONTRAST_RULE, validateProductContrasts } from "../../blueprints/social/weekly-planning/product-contrast"
import { validateVisualSource } from "../../blueprints/social/weekly-planning/visual-source"
import { compactCommercial, compileBrandKnowledge } from "../../blueprints/social/brand-discovery/knowledge"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { activeOriginal, authorCopy, authoredOutline, ORIGINAL_REPAIR, ORIGINAL_REVIEW, ORIGINAL_SCHEDULE } from "./author-handoff"
import { reviewedMeasurements, reviewSummary } from "../team/shared-assistant"
import { calendarIssues, CALENDAR_INSTRUCTIONS, planningExploration, planningDays } from "./idea-bank"
import { ideaFamily, planningCandidates, planningConditions, preparationTasks, validatePreparation } from "../../blueprints/social/ideas/preparation"
import { duplicateCopyIssues } from "../../blueprints/social/weekly-planning/duplicate-hygiene"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { compilePlanningContext } from "./advance"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { cadenceTotal, countPostChannels, emptyPosts, postCopySchema, POSTS_REVIEW_SCHEMA, independentPostScheduleSchema, minimumPurchaseSteps, normalizeStorySlides, validatePostConsiderations, validatePostSchedule, validatePostCopy, type PostSchedule, type PostCopy, type PostsPayload, type PostsReview } from "../../blueprints/social/weekly-planning/posts"
import { DIRECTED_REVIEW_LIMITS, DIRECTED_SCHEDULE_PROMPT, DIRECTED_WRITER_PROMPT, F1_SCHEDULE_PROMPT, POST_SCHEDULE_PROMPT, POST_WRITER_PROMPT, POSTS_REVIEW_PROMPT } from "../../blueprints/social/weekly-planning/prompts/posts"
import { validatePlanningProse } from "../../blueprints/social/weekly-planning/validation"
import { spreadPostDays } from "../../blueprints/social/weekly-planning/cadence"
import { postJob, compilePostGenerationContext, compilePostEditorialContext, validateVariantOperatingRules } from "../../blueprints/social/weekly-planning/post-context"
import {
  DIRECTED_POST_REVIEW_PROMPT, DIRECTED_POST_REVIEW_SCHEMA, directedPostReview, validateDirectedPostReview, type DirectedPostReview,
  POST_EDITORIAL_PROMPT, POST_EDITORIAL_SCHEMA, validatePostEditorialReview, consolidatePostReviews, type PostEditorialReview,
} from "../../blueprints/social/weekly-planning/post-editorial"
import { creativeSituations, type CreativeDirection, type CreativeInput, CREATIVE_REVIEW_SCHEMA, consolidateCreativeReview, selectedCreativeDirection, validateCreativeReview, validateCreativeSelection, type CreativeReview, type CreativeReviewInput } from "../../blueprints/social/creative/model"
import { CREATIVE_CRITIC_PROMPT } from "../../blueprints/social/creative/prompts"
import { executableChannelPlan, savedChannelPlan, channelPlanCadence, validateChannelExecutions, validateChannelPlan } from "../../blueprints/social/weekly-planning/channel-plan"
import { channelPlanningContext, fixedChannelPlan, permittedPostChannels } from "./channel-plan"

export function postChannels(run: PlanningRun, includePaused = false) {
  return permittedPostChannels(run).filter(channel => includePaused || !run.payload.cadence || (run.payload.cadence[channel] ?? 0) > 0)
}

export function postsContext(run: PlanningRun, retained?: PostSchedule["posts"]) {
  const {userPriority:_priority,revisionNote:_revision,...context} = compilePlanningContext(run, retained)
  const focus = run.payload.focus
  const audienceKeys = focus ? [focus.primaryAudienceKey, ...focus.secondaryAudienceKeys] : context.audiences.map((a) => a.audienceKey)
  return { ...context,
    selectedBrandGoals: context.selectedBrandGoals.filter((g) => !run.payload.review || run.payload.review.brandGoalKeys.includes(g.goalKey)),
    audiences: context.audiences.filter((a) => audienceKeys.includes(a.audienceKey)).map(({founderNote:_note,...audience})=>audience),
    communicationProfiles: context.communicationProfiles.filter((p) => audienceKeys.includes(p.audienceKey)),
    requestedCadence: run.payload.cadence ?? null, contentAudienceDirections: run.payload.adaptation, executionPolicy: { originalsDecidedPerVisual: true, channelsAreRecommendations: true, publishingEnabled: false, renderingAuthorized: false, founderUploadAvailable: true } }
}
function keys(run: PlanningRun) {
  const c = compilePlanningContext(run)
  return [...c.audiences.map((a) => a.audienceKey), ...c.selectedBrandGoals.map((g) => g.goalKey), ...c.contentDirections.map((d) => d.contentDirectionKey), "p[1-9][0-9]*"]
}
const PROVISIONAL_SCHEDULE = `
Both approved and conditional directions can serve the plan. Pick by strategic and creative value. Give the original and adaptations equal consideration, selecting only one version per family across the week. A conditional choice creates private preparation tasks before publication. Keep its key, including for each channel adaptation. Use null only for genuinely independent ideas. Preserve the mechanism without asserting unverified claims in any brief, visual or public wording. For conditional choices give a specific preparationFallback in Georgian for a separate review if verification fails, or say which post to defer and why. When requested for other choices set preparationFallback to null.`
const PREPARATION = `
Preparation tasks and contingencies are private, outstanding and confer no evidence or permission. The channel author owns the creative choice. Choose how to meet the actual requirements yourself. Use supplied brand knowledge within scope. Keep the idea alive while colleagues research an open issue. Do not present an unresolved promise as fact in words or visuals, even by implication. Never expose internal notes, invent confirmation or restore unsupported claims during a repair. A pending production check alone does not invalidate a draft.`

/** Preserve the legacy situation key for saved drafts. This is reader context,
 * never a requirement to turn a story into a purchase decision. */
function withBuyer(direction: CreativeDirection, input?: CreativeInput) {
  const { situationIndex, ...publicFields } = direction
  if (situationIndex === undefined) return publicFields
  const buyerHypothesis = input && creativeSituations(input)[situationIndex]
  if (!buyerHypothesis) throw Error("Missing source situation for creative direction")
  return { ...publicFields, buyerHypothesis }
}

function draftPreparation(run: PlanningRun, payload: PostsPayload, selection?: string | string[]) {
  const selected = typeof selection === "string" ? [selection] : selection
  const tasks = preparationTasks(payload, run.week, run.brandId, new Date().toISOString(), run.payload.plannedOn)
    .filter(t => !selected || t.postKeys.some(key => selected.includes(key)))
  if (tasks.some(t => t.invalid)) throw Error("Selected creative direction needs a fresh review")
  const preparation = tasks.map(({ postKeys, owner, action, deadline, fallback }) => ({
    postKeys: Array.isArray(selection) ? postKeys.filter(key => selection.includes(key)) : postKeys, owner, action, deadline, fallback,
  }))
  return preparation.length ? { prompt: PREPARATION, input: { preparation } } : { prompt: "", input: {} }
}

export async function createPostSchedule(run: PlanningRun, reason: BrandReasoner, existing?: PostsPayload) {
  const state = { ...(existing ?? emptyPosts()) }
  while (true) {
    const schedule = await advancePostSchedule(run, reason, state)
    if (schedule) return schedule
  }
}

// A single response covers a tractable set of detailed visual and copy briefs.
// The worker persists this private prefix before starting the next request.
const SCHEDULE_BATCH = 8
/** The author can leave promotion advice entirely open. The private legacy
 * view still needs a metric, which always comes from the original commission. */
export function attachSignal(plan:PostSchedule, directions:readonly CreativeDirection[]):PostSchedule {
  return {...plan,posts:plan.posts.map(post=>{
    const advice=post.consideration
    const signal=directions.find(d=>d.key===post.creativeDirectionKey)?.commission?.signal
    if (!advice || !signal) return post
    const boost=advice.boost ? {...advice.boost, signal} : {
      decision:"observe" as const, signal, reason:"ფასიან გავრცელებაზე რეკომენდაცია არ გაცემულა.", study:null,
    }
    return {...post,consideration:{...advice,boost}}
  })}
}

export async function advancePostSchedule(run: PlanningRun, reason: BrandReasoner, existing: PostsPayload): Promise<PostSchedule | null> {
  const requestedPlan = existing?.channelPlan ? savedChannelPlan(existing.channelPlan) : fixedChannelPlan(run)
  if (!requestedPlan) throw Error("Plan channel roles and counts before creating posts")
  const context = channelPlanningContext(run, existing)
  const planErrors = validateChannelPlan(requestedPlan, { allowed: permittedPostChannels(run), requested: run.payload.cadence ?? null, retained: context.retainedCounts })
  if (planErrors.length) throw Error(`Invalid saved channel plan: ${planErrors.join("; ")}`)
  const channelPlan = executableChannelPlan(requestedPlan, existing?.heldConcepts)
  const cadence = channelPlanCadence(channelPlan)
  if (cadenceTotal(cadence) === 0) return { summary: "ამ კვირაში პოსტების მომზადება შეჩერებულია.", cadenceReason: channelPlan.channels.map(c => c.omissionReason).join(" "), channelReason: channelPlan.channels.map(c => `${SOCIAL_CHANNEL_NAMES[c.channel]}: ${c.omissionReason}`).join(" "), posts: [] }
  const kept = existing.scheduleProgress?.posts ?? existing.outline?.posts ?? []
  const committed = countPostChannels(kept)
  const openings = cadenceTotal(cadence) - cadenceTotal(committed)
  if (channelPlan.channels.some(c => c.count < (committed[c.channel] ?? 0))) throw Error("Invalid schedule progress")
  const author = existing.editorial && channelPlan.channels.find(c=>c.count>(committed[c.channel] ?? 0))
  const batchSize = Math.min(SCHEDULE_BATCH, author ? author.count-(committed[author.channel] ?? 0) : openings)
  const batched = !!existing.scheduleProgress || openings > batchSize
  // Interleave channels in proportion to the outstanding decisions. Never
  // allocate an array based on an untrusted count.
  const batchAdditions = { facebook: 0, instagram: 0, linkedin: 0 }
  const channels = channelPlan.channels.map(({ channel, count }) => ({ channel, count: count - (committed[channel] ?? 0) }))
  for (let i = 0; i < batchSize; i++) {
    if (author) { batchAdditions[author.channel]++; continue }
    const score = (row: typeof channels[number]) => row.count / (batchAdditions[row.channel] + 1)
    const chosen = channels.filter(c => batchAdditions[c.channel] < c.count).reduce((a, b) => score(a) >= score(b) ? a : b)
    batchAdditions[chosen.channel]++
  }
  const target = { channels: channelPlan.channels.map(c => ({ ...c, count: (committed[c.channel] ?? 0) + batchAdditions[c.channel] })) }
  const combine = (v: PostSchedule): PostSchedule => {
    // Preserve actual decisions, including calendar opportunities and deliberate pauses.
    // Sorting is safe before any copies or uploads exist.
    const posts = existing.editorial && !existing.outline
      ? [...kept,...v.posts].sort((x,y)=>x.dayOffset-y.dayOffset)
      : spreadPostDays([...kept, ...v.posts], run.week, run.payload.plannedOn)
    // Never move a completed post (or invalidate an asset receipt) on a held-only retry.
    if (existing?.retainedReview) {
      const locked = existing.outline!.posts
      const lastDay = locked.at(-1)?.dayOffset ?? 0
      return { ...v, posts: [...locked, ...posts.slice(locked.length).map(p => ({ ...p, dayOffset: Math.max(lastDay, p.dayOffset) }))] }
    }
    return { ...v, posts }
  }
  const { available: reviewed, candidates } = existing
    ? planningExploration(existing, new Date().toISOString(), run.brandId)
    : { available: undefined, candidates: [] }
  const bank = existing?.ideaBank ?? []
  const hasConditions = candidates.some(r => r.verdict.state === "conditional")
  const families = [...new Set(candidates.map(r => ideaFamily(r, bank)))]
  const directed = existing?.creative?.mode === "directed"
  const f1 = !directed && existing?.f1?.strategyAudit !== undefined ? existing.f1 : undefined
  // The schedule is an execution step. The director's decisions cannot be
  // substituted by null or silently swapped out after a missing safety review.
  const retained = new Set(kept.map(post => post.creativeDirectionKey))
  const outstanding = directed && reviewed
    ? { ...reviewed, directions: reviewed.directions.filter(row => !retained.has(row.key)) }
    : reviewed
  if (directed && (!outstanding || existing.needsCommissions || outstanding.directions.length !== openings
    || reviewed?.directions.length !== existing.creative?.directions.length
    || outstanding.directions.some(d => !d.commission || !candidates.some(c => c.key === d.key))))
    throw Error("Incomplete or unreviewed creative commissions")
  if (directed && !openings && existing.heldConcepts?.length && existing.outline) {
    if (validateChannelExecutions([], kept, channelPlan).length) throw Error("Invalid retained schedule")
    return existing.outline
  }
  const room = { ...batchAdditions }
  const available = directed && outstanding ? { ...outstanding, directions: outstanding.directions.filter(d => {
    const channel = d.commission!.channel
    if (!room[channel]) return false
    room[channel]--
    return true
  }) } : outstanding
  if (directed && available?.directions.length !== batchSize) throw Error("Commission channel mismatch")
  const selected = new Set(available?.directions.map(d => d.key))
  const retainedPosts = kept.length <= SCHEDULE_BATCH ? kept : kept.slice(-36).map(p => ({
    title: p.title, channel: p.channels.map(c => c.channel), job: p.brief.job, takeaway: p.brief.takeaway,
    purchaseStep: p.consideration?.purchaseStep, creativeDirectionKey: p.creativeDirectionKey,
  }))
  // Match scores only to the reviewed pitch. Adaptations must stand on their own.
  // Never expose the jury, omissions, rejected alternatives or unrelated pitches.
  const scores = new Map(f1?.scores?.map(({ key, human, commercial, anchor, strength, series }) =>
    [key, { human, ...(regularFeedPilot ? {} : { commercial }), anchor, strength, series }] as const))
  const strategicReasons = candidates.filter(r => !directed || selected.has(r.key)).map(row => ({
    ...(scores.has(row.key) ? { assessment: scores.get(row.key) } : {}),
    key: row.key, ...row.strategy, shortlistRationale: existing?.ideaShortlist?.find(s => s.key === row.key)?.reason,
    measurement: row.components.measurement, status: row.verdict.state,
    family: families.indexOf(ideaFamily(row, bank)) + 1, preparation: planningConditions(row),
  }))
  const selectedPlans=existing.editorial?.selections
  const decisions=selectedPlans ? Object.fromEntries([...selected].map(key=>{
    const row=selectedPlans[key]
    if (!row) throw Error("Missing approved channel decision")
    return [key,{format:row.format,producer:row.producer,share:row.share,
      ...(row.original ? {original:row.original} : {}),
      dayOffset:Math.round((Date.parse(row.date)-Date.parse(run.week))/86400000)}]
  })) : null
  const authored = !!decisions && Object.values(decisions).some(d => d.original)
  const raw=postsContext(run,kept)
  const scoped = author && decisions ? {
    ...planningSummary(raw), socialStrategy: {objective:raw.socialStrategy?.objective,mustNotClaim:raw.socialStrategy?.plan.mustNotClaim},
    channelContext: {channel:author.channel}, recentResults:[],recentSignals:[],evidenceReview:[],
    channelBrief:existing.editorial?.briefs.channels[author.channel], decisions,
    assignedAudience:raw.weeklyBrief?.byChannel.find(c=>c.channel===author.channel)?.audience ?? raw.weeklyBrief?.audience,
    weeklyBrief:undefined, previousVersion:undefined,
  } : raw
  const result = await reason<PostSchedule>({
    step: "post_schedule", version: authored ? "author-schedule-v1" : directed ? "directed-schedule-v6" : f1 ? "founder-post-schedule-f1-v3" : "founder-post-schedule-v16",
    prompt: (author ? "You are the " + author.channel + " specialist completing your own accepted channel plan after editorial coordination. Preserve decisions by key, especially the exact date offset, format, and chosen production role. Give the photographer, illustrator or both a direct brief. For a video supply the idea to the director and screenwriter without dictating a technique. Where share is set, carry that mutually agreed source into the brief and describe your channel's use of it. Otherwise choose independently. Sharing a plan grants no usage rights or approval to cross-post. " : "") +
      (directed ? DIRECTED_SCHEDULE_PROMPT : POST_SCHEDULE_PROMPT) + (run.payload.production || author ? PRODUCTION_GUIDANCE : "") + "\n" + ACCOUNT_RULES + "\n" + SCHEDULE_CONTRAST_RULE + "\n" + CALENDAR_INSTRUCTIONS + (!directed && candidates.length ? PROVISIONAL_SCHEDULE : "") + (f1 ? "\n" + F1_SCHEDULE_PROMPT : "") + (authored ? ORIGINAL_SCHEDULE : ""),
    input: { ...scoped, channelPlan, requestedCadence: cadence, retainedPosts,
      ...(batched ? { batchAdditions, alreadyPlanned: committed } : {}),
      ...(f1 && !regularFeedPilot ? { minimumNewPurchaseSteps: minimumPurchaseSteps(kept, batchSize) } : {}),
      ...(available ? { creativeDirections: available.directions.map(d => withBuyer(d, available.input)), strategicReasons } : {}) },
    schema: independentPostScheduleSchema(available, hasConditions, !!f1, batchSize, run.payload.production ??
      (author ? {aiVideo:false,instagramVideoStory:false,availableCredits:null,renewalAt:null,renewalConfirmed:false} : undefined),!!author && !!directed),
    ground: value => {
      const plan=value as PostSchedule
      const normalized=normalizeStorySlides(authored ? { ...plan, posts:plan.posts.map(post => {
        const chosen = decisions?.[post.creativeDirectionKey ?? ""]
        if (!chosen?.original) return post
        const outline = authoredOutline(post, chosen.original)
        outline.visual.producer = chosen.producer
        return outline
      }) } : plan)
      return author && directed && available ? attachSignal(normalized,available.directions) : normalized
    },
    validate: (v) => {
      const next = v as PostSchedule
      const value = combine(next)
      const complete = authored ? next.posts.map(post =>
        authoredOutline(post, decisions?.[post.creativeDirectionKey ?? ""]?.original, true)) : next.posts
      return [
        ...next.posts.flatMap(p=>{
          const chosen=decisions?.[p.creativeDirectionKey ?? ""]
          if (!chosen) return []
          return chosen.format===p.format && chosen.dayOffset===p.dayOffset &&
            !(p.format==="image" && (chosen.producer==="photographer" && p.visual.kind!=="photo" || chosen.producer==="illustrator" && p.visual.kind!=="graphic"))
            ? [] : ["Use the agreed date, format and corresponding visual team for each decision."]
        }),
        ...validatePostSchedule(value, run.payload.directions.map((_, i) => `d${i + 1}`)),
        ...validateChannelExecutions(next.posts, value.posts, target),
        ...validateProductContrasts(complete, run.payload.basis.payload, reviewedMeasurements(run.payload.basis.payload,run.payload.sourceRefresh)),
        ...complete.flatMap((p, i) => {
          const brand = run.payload.basis.payload.understanding
          const errors = validateVisualSource(p, brand)
          if (p !== next.posts[i] && !errors.length) errors.push(...validateVisualSource(next.posts[i]!, brand))
          return errors.map(problem => "posts[" + i + "]: " + problem)
        }),
        ...(available ? validateCreativeSelection(next.posts, available) : []),
        ...validatePreparation(value.posts, candidates, bank),
        ...(directed || f1 ? validatePostConsiderations(kept, next.posts, directed ? available! : undefined) : []),
        ...validatePlanningProse(authored ? { ...next, posts: complete } : v, [...keys(run), ...(existing?.creative?.directions.map(d => d.key) ?? [])]),
      ]
    },
  })
  if (decisions) for (const post of result.posts) {
    const decision=decisions[post.creativeDirectionKey!]
    if (decision) post.visual.producer=decision.producer
  }
  const full = combine(result)
  if (validateChannelExecutions(result.posts, full.posts, target).length) throw Error("Incomplete schedule batch")
  if (openings > batchSize) {
    existing.scheduleProgress = full
    return null
  }
  if (validateChannelExecutions(result.posts, full.posts, channelPlan).length) throw Error("Incomplete weekly schedule")
  delete existing.scheduleProgress
  return full
}
/** Use the same eligible claim projection for the writer and the final reader.
 * A price observation, client note or another concept's proof is never evidence.
 * Source material and private URLs stay in the bank. Expiry is checked again
 * at preparation and dispatch independently of this model context. */
export function postFacts(run: PlanningRun, payload: PostsPayload, post: PostSchedule["posts"][number],
  at = new Date().toISOString()) {
  const day = Date.parse(run.week + "T00:00:00+04:00") + post.dayOffset * 86400000
  const row = payload.creative?.mode === "directed" && post.creativeDirectionKey
    ? planningCandidates(payload, at, run.brandId).find(r => r.key === post.creativeDirectionKey) : undefined
  const eligibleProof = (row?.components.claims ?? []).flatMap(({ evidence }) => {
    if (!evidence || !Number.isFinite(day) || Date.parse(evidence.validUntil) < day + 86400000) return []
    const { ref, type, text, verifiedAt, validUntil } = evidence
    return [{ ref, type, text, verifiedAt, validUntil }]
  })
  return { publicFacts: eligibleProof.map(e => e.text), eligibleProof }
}

export async function writePost(run: PlanningRun, payload: PostsPayload, key: string, reason: BrandReasoner) {
  const post = payload.outline!.posts[Number(key.slice(1)) - 1]!
  const executionRun = payload.operatingRules ? { ...run, payload: { ...run.payload, operatingRules: payload.operatingRules } } : run
  const concept = selectedCreativeDirection(payload, post)
  const directed = payload.creative?.mode === "directed"
  if (directed && !concept?.commission) throw Error("Missing creative commission")
  const conditions = draftPreparation(run, payload, key)
  const screenplay=payload.editorial?.scripts?.[key]
  const authorContext=compilePostGenerationContext(executionRun, post, directed)
  const original = activeOriginal(payload, post, run.brandId)
  const schema = postCopySchema(post, !!original)
  const validate = (v: unknown) => [
    ...validatePostCopy(v as PostCopy, post),
    ...(screenplay && !payload.repairDrafts?.[key] ? (v as PostCopy).variants.flatMap(c=>
      c.script===screenplay.script && JSON.stringify(c.onScreenText)===JSON.stringify(screenplay.onScreenText)
        ? [] : ["Respect the approved video script and exact overlay text."]) : []),
    ...(v as PostCopy).variants.flatMap(variant => validateVariantOperatingRules(variant, executionRun.payload.operatingRules ?? [])),
    ...validatePlanningProse(v, [...keys(run), ...(payload.creative?.directions.map(d => d.key) ?? [])]),
  ]
  const previous = payload.repairDrafts?.[key]
  let correction: { previousDraft: PostCopy; validationErrors: string[] } | undefined
  if (original && !previous) {
    const draft = payload.copies[key] ?? authorCopy(post, original, screenplay)
    if (validateSchema(draft, schema).length) throw Error("Invalid author copy for this placement")
    const validationErrors = validate(draft)
    if (!validationErrors.length) return draft
    // A deterministic violation can require a local correction before review.
    // Never silently replace an existing client-edited draft.
    if (payload.copies[key]) throw Error("Existing draft requires explicit repair")
    correction = { previousDraft: draft, validationErrors }
  }
  const { points, ...obligations } = authorContext.task.brief
  return reason<PostCopy>({
    step: `post_writer_${key}`, version: original ? "author-repair-v1" : directed ? "directed-writer-v5" : "founder-post-writer-v11",
    prompt: (directed ? DIRECTED_WRITER_PROMPT : POST_WRITER_PROMPT) + "\n" + CALENDAR_INSTRUCTIONS + conditions.prompt + (original ? ORIGINAL_REPAIR : ""),
    input: {
      ...(original ? { original } : {}),
      ...(screenplay?{screenplay}:{}),
      ...(payload.editorial ? {channelBrief:payload.editorial.briefs.channels[post.channels[0]!.channel],
        mandatory:payload.editorial.assignment?.[post.channels[0]!.channel]?.mandatory} : {}),
      ...conditions.input, siteReview:reviewSummary(run.payload.basis.payload,run.payload.sourceRefresh), editorialDay: planningDays(run.week)[post.dayOffset], ...authorContext,
      ...(directed ? { task: { ...authorContext.task, brief: obligations }, optionalIdeas: points } : {}),
      ...postFacts(executionRun, payload, post),
      ...(concept ? { creativeDirection: {
        ...withBuyer(concept, payload.creative?.input),
        ...(concept.commission ? { commission: creativeJob(concept.commission) } : {}),
      }, plannedVisual: post.visual } : {}),
      channelRoles: payload.channelPlan?.channels.filter(c => post.channels.some(p => p.channel === c.channel)) ?? [],
      siblingJobs: payload.outline!.posts.slice(Math.max(0, Number(key.slice(1)) - 19), Number(key.slice(1)) + 18)
        .filter(p => p !== post && p.channels.some(c => post.channels.some(selected => selected.channel === c.channel)))
        .map(p => ({ job: p.brief.job, takeaway: p.brief.takeaway })),
      previousDraft: previous ?? null, ...correction, reviewFeedback: payload.review?.issues.filter(i => i.postKey === key && (!directed || i.severity === "blocking")) ?? [],
      repairInstructions: payload.repairFeedback?.[key]?.instructions ?? [],
    },
    schema,
    ...(directed && payload.editorial && !original && !previous ? { cacheWriterPrefix: true } : {}),
    validate,
  })
}
export function creativeReviewInput(run: PlanningRun, payload: PostsPayload, selected?: string[]): CreativeReviewInput[] {
  return payload.outline!.posts.flatMap((post, i) => {
    if (selected && !selected.includes("p" + (i + 1))) return []
    const concept = selectedCreativeDirection(payload, post)
    if (!concept) return []
    const postKey = `p${i + 1}`
    const draft = payload.copies[postKey]
    if (!draft) throw Error("Cannot review incomplete post copies")
    const audiences = compilePostGenerationContext(run, post).internalGuidance.audiences.map(({ name, situation }) => ({ name, situation }))
    return draft.variants.map(variant => ({ postKey, platform: variant.channel, concept: withBuyer(concept, payload.creative?.input), audiences, draft: variant, plannedVisual: post.visual }))
  })
}
export async function reviewCreativePosts(run: PlanningRun, payload: PostsPayload, reason: BrandReasoner, selected?: string[]): Promise<CreativeReview> {
  if (payload.creative?.mode === "directed") return { posts: [] }
  const posts = creativeReviewInput(run, payload, selected)
  if (!posts.length) return { posts: [] }
  const conditions = draftPreparation(run, payload, selected)
  return reason<CreativeReview>({
    step: "creative_critic", version: "creative-critic-v4", prompt: CREATIVE_CRITIC_PROMPT + conditions.prompt,
    input: { posts, ...conditions.input }, schema: CREATIVE_REVIEW_SCHEMA,
    validate: value => validateCreativeReview(value as CreativeReview, posts),
  })
}
export async function reviewPosts(run: PlanningRun, payload: PostsPayload, reason: BrandReasoner, creativeReason: BrandReasoner = reason) {
  const state = { ...payload }
  while (true) {
    const result = await advancePostReview(run, state, reason, creativeReason)
    if (result) return result
  }
}

// Eight legacy posts can include up to twenty-four distinct channel variants.
const REVIEW_BATCH = 8
export async function advancePostReview(run: PlanningRun, payload: PostsPayload, reason: BrandReasoner, creativeReason: BrandReasoner = reason, correctionKey?: string): Promise<PostsReview | null> {
  const executionRun = payload.operatingRules ? { ...run, payload: { ...run.payload, operatingRules: payload.operatingRules } } : run
  const postKeys = payload.outline!.posts.map((_, i) => `p${i + 1}`)
  const directed = payload.creative?.mode === "directed"
  if (postKeys.some(key => !payload.copies[key])) throw Error("Cannot review incomplete post copies")
  // Explicit recovery appends newly resolved commissions after the completed prefix.
  // Keep real post keys in the model request and never resubmit completed copy.
  const retained = directed ? payload.retainedReview : undefined
  const count = retained?.count ?? 0
  const previous = postKeys.slice(0, count)
  if (retained && (!Number.isInteger(count) || count < 1 || count > postKeys.length ||
    retained.review.issues.some(i => i.severity === "blocking" || !previous.includes(i.postKey)) ||
    retained.review.editorial?.posts.some(p => !previous.includes(p.postKey))))
    throw Error("Incomplete retained post review")
  // Recheck a corrected draft only. A calendar or cross-post conflict can still
  // be detected deterministically across the entire week, including the old copy.
  const prior = directed && payload.repairs > 0 ? payload.review : null
  const repaired = new Set(prior?.issues.filter(i => i.severity === "blocking").map(i => i.postKey))
  const incremental = !!prior && repaired.size > 0 && postKeys.every(k =>
    repaired.has(k) || prior.editorial?.posts.some(p => p.postKey === k && !p.issues.length))
  // A follow-up to a completed review requests an isolated assessment. The
  // editor merges it only if the correction passes, keeping every other row.
  if (correctionKey !== undefined && (!postKeys.includes(correctionKey) || retained || payload.reviewProgress ||
      !payload.review?.issues.some(i => i.postKey === correctionKey && i.severity === "blocking")))
    throw Error("Invalid correction target")
  const preserved = correctionKey ? undefined : incremental ? prior : retained?.review
  const requested = correctionKey ? [correctionKey] : postKeys.slice(count).filter(k => !incremental || repaired.has(k))
  const progress = payload.reviewProgress
  const start = progress?.completed ?? 0
  if (progress && (start < 1 || start >= requested.length || !Number.isSafeInteger(start))) throw Error("Invalid review progress")
  const pending = requested.slice(start, start + REVIEW_BATCH)
  const outline = { ...payload.outline!, posts: pending.map(key => payload.outline!.posts[Number(key.slice(1)) - 1]!) }
  const postContexts = outline.posts.map((post, i) => {
    const commission = directed && selectedCreativeDirection(payload, post)?.commission
    if (directed && !commission) throw Error("Missing creative commission")
    const context = postJob(executionRun, post)
    const cut = payload.editorial?.scripts?.[pending[i]!]
    const original = activeOriginal(payload, post, run.brandId)
    const fields = { postKey: pending[i]!, ...context, ...postFacts(executionRun, payload, post),
      ...(original ? { original } : {}),
      ...(cut?.segments ? { plannedEdit: {segments:cut.segments, titleTimes:cut.titleTimes, treatment:cut.treatment} } : {}) }
    if (!commission) return fields
    const { job, takeaway, mustNotSay } = post.brief
    // The intended reaction stays visible as context. It is a hypothesis,
    // never an obligation that can force a rewrite.
    const mandatory = payload.editorial?.assignment?.[commission.channel]?.mandatory ?? null
    return { ...fields, commission, mandatory, task: { ...context.task, brief: {job, takeaway, mustNotSay} },
      commitments: [job, takeaway, ...(mandatory ? [mandatory] : [])] }
  })
  const conditions = draftPreparation(run, payload, pending)
  const input = {
    ...conditions.input, editorialDays: planningDays(run.week),
    brandKnowledge:compileBrandKnowledge(run.payload.basis.payload),
    siteReview:reviewSummary(run.payload.basis.payload,run.payload.sourceRefresh),
    ...(directed ? {} : { internalGuidance: compactCommercial(run.payload.basis.payload) }),
    postContexts, weeklyOutline: directed ? {
      posts: outline.posts.map(({ title, dayOffset, contrast, visual, format }) => ({ title, dayOffset, contrast, format,
        visual: { kind: visual.kind, source: visual.source, producer: visual.producer, aspectRatio: visual.aspectRatio } })),
    } : outline,
    drafts: Object.fromEntries(pending.map(key => [key, payload.copies[key]])),
  }
  const authored = postContexts.some(context => context.original)
  const checks = "\n" + CALENDAR_INSTRUCTIONS + conditions.prompt + (authored ? ORIGINAL_REVIEW : "") +
    (conditions.prompt ? " Block drafts that treat outstanding conditions as confirmed." : "")
  const finish = (part: PostsReview): PostsReview | null => {
    const earlier = progress?.review
    const combined = earlier ? {
      summary: "შემოწმებულია " + (start + pending.length) + " პოსტი.",
      editorial: { posts: [...(earlier.editorial?.posts ?? []), ...(part.editorial?.posts ?? [])] },
      issues: [...earlier.issues, ...part.issues],
      ...(earlier.creative || part.creative ? { creative: { posts: [...(earlier.creative?.posts ?? []), ...(part.creative?.posts ?? [])] } } : {}),
    } : part
    if (start + pending.length < requested.length) {
      payload.reviewProgress = { completed: start + pending.length, review: combined }
      return null
    }
    delete payload.reviewProgress
    let review: PostsReview = combined
    if (preserved && requested.length) {
      const keep = (item: { postKey: string }) => postKeys.includes(item.postKey) && !requested.includes(item.postKey)
      const assessments = [...(preserved.editorial?.posts.filter(keep) ?? []), ...(combined.editorial?.posts ?? [])]
      review = {
        ...combined, issues: [...preserved.issues.filter(keep), ...combined.issues],
        editorial: { posts: assessments.sort((a, b) => postKeys.indexOf(a.postKey) - postKeys.indexOf(b.postKey)) },
      }
    }
    // Compare new copy with every retained draft even when the DB returned copies out of order.
    const order = [...postKeys.filter(k => !requested.includes(k)), ...requested]
    const ordered = directed || correctionKey ? { ...payload, copies: Object.fromEntries(order.map(key => [key, payload.copies[key]!])) } : payload
    const calendar = payload.editorial?.selections ? { ...payload, outline: { ...payload.outline!,
      posts: payload.outline!.posts.map(post => authoredOutline(post, payload.editorial?.selections?.[post.creativeDirectionKey ?? ""]?.original, true)),
    } } : payload
    const deterministic = [...calendarIssues(run.week, calendar), ...duplicateCopyIssues(ordered, run.payload.priorCopy)]
    if (correctionKey) return { ...review, issues: [...review.issues, ...deterministic.filter(i => i.postKey === correctionKey)] }
    const additional = deterministic.filter(i => !preserved || !review.issues.some(
      prior => prior.postKey === i.postKey && prior.severity === i.severity && prior.message === i.message))
    return { ...review, issues: [...review.issues, ...additional] }
  }
  if (directed) {
    if (retained && !pending.length) return finish(retained.review)
    const posts = postContexts.map(context => ({ ...context, draft: payload.copies[context.postKey]! }))
    // One shared style/voice envelope per batch, while proof, directives,
    // the purpose, qualifications and planned images stay with each post.
    const shared = postContexts[0]!
    const readerInput = postContexts.length > 1 ? {
      ...input, voice: shared.voice, communication: shared.communication,
      postContexts: postContexts.map(({ voice: _voice, communication: _communication, ...specific }) => specific),
    } : input
    const review = await reason<DirectedPostReview>({
      step: "post_review", version: authored ? "author-review-v1" : "directed-review-v5",
      prompt: DIRECTED_POST_REVIEW_PROMPT + DIRECTED_REVIEW_LIMITS + checks,
      input: readerInput, schema: DIRECTED_POST_REVIEW_SCHEMA,
      validate: v => [...validateDirectedPostReview(v as DirectedPostReview, posts), ...validatePlanningProse(v, keys(run))],
    })
    return finish(directedPostReview(review))
  }
  const editorialPosts = outline.posts.map((post, i) => ({
    postKey: pending[i]!, ...compilePostEditorialContext(executionRun, post), draft: payload.copies[pending[i]!]!,
  }))
  // Independent calls share the existing worker stage/lease budget and one repair pass.
  const results = await Promise.allSettled([
    reason<PostsReview>({
      step: "post_review", version: "founder-post-review-v6",
      prompt: POSTS_REVIEW_PROMPT + checks, input,
      schema: POSTS_REVIEW_SCHEMA,
      validate: (v) => [
        ...((v as PostsReview).issues.some(i => !pending.includes(i.postKey)) ? ["Unknown post key"] : []),
        ...validatePlanningProse(v, keys(run)),
      ],
    }),
    reason<PostEditorialReview>({
      step: "post_editorial", version: "founder-post-editorial-v4",
      prompt: POST_EDITORIAL_PROMPT + conditions.prompt,
      input: { posts: editorialPosts, ...conditions.input }, schema: POST_EDITORIAL_SCHEMA,
      validate: (v) => [...validatePostEditorialReview(v as PostEditorialReview, editorialPosts), ...validatePlanningProse(v, keys(run))],
    }),
    reviewCreativePosts(run, payload, creativeReason, pending),
  ])
  const [safety, editorial, creative] = results
  if (safety.status === "rejected") throw safety.reason
  if (editorial.status === "rejected") throw editorial.reason
  if (creative.status === "rejected") throw creative.reason
  const standard = consolidatePostReviews(safety.value, editorial.value)
  const combined = creative.value.posts.length ? consolidateCreativeReview(standard, creative.value) : standard
  return finish(combined)
}
