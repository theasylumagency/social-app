import { editorPreparation } from "../../lib/brand/editor-preparation"
import { editorRules, assertEditorSettled } from "./editor-threads"
import { recheckContext } from "./editor-recheck"
import { reviewTexts } from "./editor-signoff"
import { orderRevision, type ProductionOrder } from "./order-record"
import { requireChannelStudy, validWeeklyChannels, validChannelLease } from "./channel-study"
import { presentOutline, type OutlineView } from "../../lib/brand/outline-document"
import { editorialSummary } from "../../blueprints/social/weekly-planning/editorial"
import { authorScenes } from "../../blueprints/social/weekly-planning/author-scenes"
import { approveWeeklyVideos, videoOverview } from "./weekly-video-store"
import { cadenceTotal } from "../../blueprints/social/weekly-planning/posts"
import { planningEvidenceSnapshot } from "../../blueprints/social/weekly-planning/account-evidence"
import { preparationView, recordPreparation } from "../../application/weekly-planning/preparation"
import { currentWeeklyOperation } from "./weekly-operation-access"
import { operatingChannels, type SocialStrategy } from "../../blueprints/social/strategy/model"
import { readStrategyView, readPrivatePlanningReviews } from "./social-strategy-store"
import { hasDraftSubscription as hasSubscription, draftOperation, studioBrand, freeGrant, studioProfile, replanPilot } from "./studio-access"
import { copyTexts } from "../../blueprints/social/weekly-planning/duplicate-hygiene"
import { OPERATOR_LEASE_MS } from "../models/runtime-policy"
import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { IsoDateTime } from "../../core/domain"
import type { BrandDossier } from "../../blueprints/social/brand-discovery/model"
import { planningDiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { publicBrandDossier, publicSocialStrategy } from "../../application/social-strategy/client-view"
import type { PlanningRun, PlanningPayload, PlanningView } from "../../blueprints/social/weekly-planning/model"
import { summarizePlan } from "../../blueprints/social/weekly-planning/model"
import { approveWeeklyPlan, requestWeeklyPlanChanges, supersedeWeeklyPlan } from "../../blueprints/social/weekly-plan-lifecycle"
import { currentWeek, isWeek } from "../../application/dashboard/model"
import type { BrandModelRun } from "../models/brand-reasoning"
import { isDiscoveryId } from "./brand-discovery-store"
import { emptyPosts, isPostCadence, countPostChannels, type PostsPayload, type PostCadence } from "../../blueprints/social/weekly-planning/posts"
import { resizePostSchedule, spreadPostDays } from "../../blueprints/social/weekly-planning/cadence"
import { assemblePlanningRun } from "../../application/weekly-planning/advance"
import type { DirectorClarifications } from "../../application/weekly-planning/weekly-handoff"
import { fixedChannelPlan, permittedPostChannels } from "../../application/weekly-planning/channel-plan"
import { readWeeklyPosts, listPostAssets } from "./weekly-posts-store"
import { listChannelPolicies, listOperatingRules } from "./operating-policy-store"

type Row = { id: string; owner_user_id: string; brand_id: string; week: string; version: number; status: PlanningRun["status"]; step: PlanningRun["step"]; payload: PlanningPayload; error: string | null; lease_until: Date | null; created_at: Date; updated_at: Date }
const fields = "r.*,to_char(r.week_start,'YYYY-MM-DD') AS week"
const owned = "r.owner_user_id=$1 AND EXISTS(SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=r.brand_id AND w.owner_user_id=$1)"
const fromRow = (r: Row): PlanningRun => ({ id: r.id, ownerId: r.owner_user_id, brandId: r.brand_id, week: r.week, version: r.version, status: r.status, step: r.step, payload: r.payload, error: r.error, leaseUntil: r.lease_until?.toISOString() ?? null, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() })
export class PlanningConflict extends Error {}
async function transaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>, existing?: PoolClient): Promise<T> {
  if (existing) return fn(existing)
  const c = await pool.connect()
  try { await c.query("BEGIN"); const result = await fn(c); await c.query("COMMIT"); return result }
  catch (error) { await c.query("ROLLBACK"); throw error }
  finally { c.release() }
}
async function lockBrandWeek(c: PoolClient, ownerId: string, brandId: string, week: string) {
  const access = await c.query("SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=$1 AND w.owner_user_id=$2", [brandId, ownerId])
  if (!access.rowCount) throw new Error("ბრენდი ვერ მოიძებნა.")
  if (!await hasSubscription(c, ownerId)) throw new Error("გასაგრძელებლად განაახლეთ გამოწერა.")
  if (week !== currentWeek()) throw new Error("ახალი სამუშაო მხოლოდ მიმდინარე კვირისთვის მზადდება.")
  // Shares the foundation-confirmation lock; an approval cannot race a new dossier.
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`brand-confirm:${brandId}`])
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`weekly-plan:${brandId}:${week}`])
}
async function budget(c: PoolClient, ownerId: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`weekly-budget:${ownerId}`])
  const n = await c.query<{ n: number }>("SELECT count(*)::int n FROM weekly_planning_events e JOIN weekly_planning_runs r ON r.id=e.run_id WHERE r.owner_user_id=$1 AND e.kind IN ('started','retried') AND e.created_at>now()-interval '1 hour'", [ownerId])
  if (n.rows[0]!.n >= 12) throw new Error("ბოლო საათში ბევრი გეგმა მოითხოვეთ. მოგვიანებით სცადეთ; შენახული გეგმები ხელმისაწვდომია.")
}
async function basis(c: Pool | PoolClient, ownerId: string, brandId: string): Promise<BrandDossier | null> {
  const result = await c.query<{ session_id: string; revision: number; confirmed_at: Date; payload: BrandDossier["payload"] }>("SELECT d.* FROM brand_dossiers d JOIN brands b ON b.id=d.brand_id JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1 AND b.id=$2 ORDER BY d.id DESC LIMIT 1", [ownerId, brandId])
  const r = result.rows[0]
  return r ? { sessionId: r.session_id, revision: r.revision, confirmedAt: r.confirmed_at.toISOString(), payload: planningDiscoveryPayload(r.payload) } : null
}
function assertBasis(d: BrandDossier | null): asserts d is BrandDossier {
  if (!d?.payload.understanding || !d.payload.landscape || !d.payload.envelope || d.payload.landscape.version !== d.revision || d.payload.envelope.landscapeVersion !== d.revision) throw new Error("ჯერ ბრენდის გაცნობა დაასრულეთ და მისი საფუძველი დაადასტურეთ.")
  const p = d.payload
  const entries = p.landscape!.entries.filter((e) => e.influence !== "none")
  if (!entries.length || p.profiles.length !== entries.length || entries.some((e) => p.profiles.filter((profile) => profile.audience.id === e.audience.id && profile.audience.source === e.source && profile.landscapeVersion === d.revision).length !== 1) || (p.feedback.selectedGoalIds ?? []).some((id) => !p.goals.some((g) => g.id === id))) throw new Error("ბრენდის აუდიტორიებისა და კომუნიკაციის მიმდინარე ვერსია დასაზუსტებელია.")
}
async function event(c: PoolClient, runId: string, kind: string, payload: unknown) {
  await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,$2,$3::jsonb)", [runId, kind, JSON.stringify(payload)])
}
export async function readPlanningRun(pool: Pool, ownerId: string, id: string): Promise<PlanningRun | null> {
  const r = await pool.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE ${owned} AND r.id=$2`, [ownerId, id])
  return r.rows[0] ? fromRow(r.rows[0]) : null
}
/** A worker may use a private comparison. The page and client API never receive it. */
export function planningClientRun(run: PlanningRun | null) {
  if (!run) return null
  const payload = { ...run.payload, basis: publicBrandDossier(run.payload.basis) }
  delete payload.sourceRefresh
  if (payload.socialStrategy) payload.socialStrategy = publicSocialStrategy(payload.socialStrategy)
  return { ...run, payload }
}

export async function readPlanningView(pool: Pool, ownerId: string, brandId: string, week: string): Promise<PlanningView & {reviewContext?:ReturnType<typeof recheckContext>;studio?:OutlineView;desk?:ReturnType<typeof editorPreparation>;visuals?:Record<string,string>;scenes?:Record<string,string[]>}> {
  const [r, approved, history, foundation, strategy] = await Promise.all([
    pool.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE ${owned} AND r.brand_id=$2 AND r.week_start=$3::date AND r.status NOT IN ('superseded','changesRequested') ORDER BY r.version DESC LIMIT 1`, [ownerId, brandId, week]),
    pool.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE ${owned} AND r.brand_id=$2 AND r.week_start=$3::date AND r.status='approved' LIMIT 1`, [ownerId, brandId, week]),
    pool.query<{ id: string; version: number; status: PlanningRun["status"]; updated_at: Date; objective: string | null }>(`SELECT r.id,r.version,r.status,r.updated_at,r.payload->'objective'->>'objective' AS objective FROM weekly_planning_runs r WHERE ${owned} AND r.brand_id=$2 AND r.week_start=$3::date ORDER BY r.version DESC LIMIT 20`, [ownerId, brandId, week]),
    basis(pool, ownerId, brandId),
    readStrategyView(pool, ownerId, brandId),
  ])
  const run = r.rows[0] ? fromRow(r.rows[0]) : null
  const [posts, assets] = run ? await Promise.all([readWeeklyPosts(pool, ownerId, run.id), listPostAssets(pool, ownerId, run.id)]) : [null, []]
  const previousId = approved.rows[0]?.id
  const [approvedPosts, approvedAssets] = previousId && previousId !== run?.id ? await Promise.all([readWeeklyPosts(pool, ownerId, previousId), listPostAssets(pool, ownerId, previousId)]) : [null, []]
  const preparation = run && posts ? preparationView(run, posts.payload, assets) : []
  // Project the editor's signed-off schedule before private drafts are stripped.
  const studio=run && posts && studioBrand()===brandId && !freeGrant() ? presentOutline(run,posts,[]) : null
  const desk=run && studioBrand()===brandId && !freeGrant() ? editorPreparation(preparation,posts,run) : null
  const visuals:Record<string,string>={}
  const scenes:Record<string,string[]>={}
  if(studio && posts?.payload.editorial){
    const selected=posts.payload.editorial.selections
    posts.payload.outline?.posts.forEach((p,i)=>{
      const text=selected?.[p.creativeDirectionKey??""]?.visualPreview
      if(text)visuals["p"+(i+1)]=text
      if (posts.status==="ready" && posts.runId===run?.id && posts.payload.studioReview && !posts.payload.studioPause) {
        const frames=authorScenes(posts.payload,p,brandId)
        if (frames) scenes["p"+(i+1)]=frames
      }
    })
  }
  const reviewContext=desk && posts ? recheckContext(posts) : undefined
  // A partly planned or reviewed week is not a client-facing result.
  for (const batch of [posts, approvedPosts]) {
    if (!batch) continue
    if (batch.payload.editorial) batch.payload.editorialDecisions=editorialSummary(batch.payload)
    delete batch.payload.team
    delete batch.payload.editorial
    delete batch.payload.outlineFacts
    delete batch.payload.finalQuestions
    delete batch.payload.pendingFactReview
    delete batch.payload.scheduleProgress
    delete batch.payload.reviewProgress
  }
  const motion = run && await videoOverview(pool,ownerId,brandId,week)
  return { ...(desk?{desk,visuals,scenes}:{}), ...(reviewContext?{reviewContext}:{}), ...(studio ? {studio} : {}), ...(motion ? {motion} : {}), run:planningClientRun(run), posts, assets, preparation, approvedPosts, approvedAssets, approved: approved.rows[0] ? planningClientRun(fromRow(approved.rows[0])) : null, history: history.rows.map((r) => ({ id: r.id, version: r.version, status: r.status, updatedAt: r.updated_at.toISOString(), objective: r.objective })), basis: foundation && publicBrandDossier(foundation), stale: !!run && (run.payload.socialStrategy?.id !== strategy.active?.id || !run.payload.socialStrategy || run.payload.basis.sessionId !== foundation?.sessionId || run.payload.basis.revision !== foundation.revision) }
}

export type BeginPlanningInput = { id: string; brandId: string; week: string } & (
  | { replan?: false; priority: string; parentId?: string; parentVersion?: number; revisionNote?: string }
  | { replan: true; parentId: string; parentVersion: number; priority?: never; revisionNote?: never }
)

// A production order has its own signed text receipts. The general planning
// approval flag is never set by commission(), even after every item is ready.
async function requireCompletedWeek(c: PoolClient, ownerId: string, run: PlanningRun, strategy: SocialStrategy, foundation: BrandDossier) {
  const changed = () => new PlanningConflict("კვირის გეგმა ან შეკვეთა შეიცვალა. განაახლეთ გვერდი.")
  const p = run.payload
  const signed = p.socialStrategy
  if (run.ownerId !== ownerId || run.status !== "ready" || run.step !== "ready" || run.leaseUntil ||
      !p.manualPostDrafts || !p.plan || !p.focus || !p.review || signed?.id !== strategy.id ||
      signed.revision !== strategy.revision || signed.payload.channelStudy?.key !== strategy.payload.channelStudy?.key ||
      strategy.payload.conversation?.at(-1)?.status === "pending" ||
      [p.basis, strategy.payload.basis].some(b => b.sessionId !== foundation.sessionId || b.revision !== foundation.revision))
    throw changed()
  await assertEditorSettled(c, run.id)
  const locked = await c.query<{ payload: ProductionOrder }>(`SELECT e.payload FROM weekly_planning_events e
    JOIN weekly_post_batches p ON p.run_id=e.run_id JOIN weekly_planning_runs r ON r.id=e.run_id
    JOIN brands b ON b.id=r.brand_id
    WHERE e.run_id=$1 AND e.kind='studio-order' AND e.payload->>'workspace'=b.workspace_id
      AND p.status='ready' AND p.step='ready' AND p.approved_at IS NULL AND p.lease_token IS NULL AND r.lease_token IS NULL
      AND NOT EXISTS(SELECT 1 FROM weekly_planning_events z WHERE z.run_id=r.id AND z.kind='studio-start' AND z.payload?'replanFrom')
      AND NOT EXISTS(SELECT 1 FROM brand_discovery_sessions s WHERE s.brand_id=r.brand_id AND s.owner_user_id=r.owner_user_id AND s.status<>'confirmed')
      AND NOT EXISTS(SELECT 1 FROM weekly_video_production v WHERE v.run_id=r.id)
      AND NOT EXISTS(SELECT 1 FROM cabinet_week_versions v WHERE v.brand_id=r.brand_id AND v.week_start=r.week_start AND v.created_at>r.created_at)
    ORDER BY e.id DESC LIMIT 1 FOR UPDATE OF e,p`, [run.id])
  const order = locked.rows[0]?.payload
  if (order?.state !== "done" || order.activeMovie || order.items.some(item => item.status !== "ready")) throw changed()
  const posts = await readWeeklyPosts(c, ownerId, run.id)
  if (!posts || orderRevision(posts.payload, await listPostAssets(c, ownerId, run.id)) !== order.revision) throw changed()
  const { summary } = await reviewTexts(c, run, posts, [], [])
  if (!summary.total || summary.approved !== summary.total) throw changed()
}

export async function beginWeeklyPlanning(pool: Pool, ownerId: string, input: BeginPlanningInput, client?: PoolClient): Promise<PlanningRun> {
  if (!isDiscoveryId(input.id) || !isWeek(input.week) || typeof input.brandId !== "string" || input.brandId.length > 160) throw new Error("შეამოწმეთ ბრენდი, კვირა და პრიორიტეტი.")
  if (input.replan) {
    if (input.replan !== true || freeGrant() || studioBrand() !== input.brandId || !isDiscoveryId(input.parentId) ||
        !Number.isSafeInteger(input.parentVersion) || input.parentVersion < 1 || input.priority !== undefined || input.revisionNote !== undefined)
      throw new PlanningConflict("გადაამოწმეთ კვირის გეგმა.")
  } else {
    if (typeof input.priority !== "string" || input.priority.length > 1200) throw new Error("შეამოწმეთ ბრენდი, კვირა და პრიორიტეტი.")
    if (input.parentId && (!isDiscoveryId(input.parentId) || !Number.isSafeInteger(input.parentVersion) || typeof input.revisionNote !== "string" || input.revisionNote.trim().length < 10 || input.revisionNote.length > 2000)) throw new Error("გეგმის დაზუსტება უნდა შეიცავდეს 10–2000 სიმბოლოს.")
  }
  return transaction(pool, async (c) => {
    await budget(c, ownerId)
    await lockBrandWeek(c, ownerId, input.brandId, input.week)
    const duplicate = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE r.id=$1`, [input.id])
    if (duplicate.rows[0]) {
      if (input.replan) throw new PlanningConflict("გეგმა უკვე არსებობს. განაახლეთ გვერდი.")
      const r = fromRow(duplicate.rows[0]); if (r.ownerId !== ownerId || r.brandId !== input.brandId || r.week !== input.week) throw new Error("გეგმა ვერ მოიძებნა.")
      return r
    }
    const latest = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE r.brand_id=$1 AND r.week_start=$2::date AND r.status NOT IN ('superseded','changesRequested') ORDER BY r.version DESC LIMIT 1 FOR UPDATE`, [input.brandId, input.week])
    const previous = latest.rows[0] ? fromRow(latest.rows[0]) : null
    const nextVersion = Number((await c.query<{ n: number }>("SELECT coalesce(max(version),0)+1 AS n FROM weekly_planning_runs WHERE brand_id=$1 AND week_start=$2::date", [input.brandId, input.week])).rows[0]!.n)
    if (input.parentId && (!previous || previous.id !== input.parentId || previous.version !== input.parentVersion || !["ready", "approved", "failed"].includes(previous.status))) throw new PlanningConflict("გეგმა სხვა ჩანართში შეიცვალა ან ჯერ მზადდება. განაახლეთ გვერდი.")
    if (input.week !== currentWeek()) throw new Error("ახალი გეგმა მხოლოდ მიმდინარე კვირისთვის იქმნება. ძველი კვირები ისტორიად რჩება.")
    if (!await hasSubscription(c, ownerId, input.brandId)) throw new Error("განაახლეთ გამოწერა.")
    const view = await readStrategyView(c, ownerId, input.brandId)
    const grant = freeGrant()
    const strategy = grant ? (grant.id===input.id && view.latest?.status==="proposed" &&
      view.latest.id===grant.id && view.latest.payload.basis.sessionId===grant.id ? view.latest : null) : view.active
    if (!strategy?.payload.proposal) throw new Error("ჯერ სოციალური სტრატეგიის მიზანი დაადასტურეთ.")
    if (!grant) await requireChannelStudy(c,ownerId,input.brandId,strategy)
    // A provisional free outline or a plan from a different approved strategy
    // must never be resumed as this strategy's weekly work.
    const fresh = !input.parentId && previous && previous.payload.socialStrategy?.id !== strategy.id
    if (!input.parentId && previous && !fresh) return previous
    const reviewed = (await readPrivatePlanningReviews(c, ownerId, input.brandId, strategy.payload.basis.sessionId)).filter((e) => e.week <= input.week)
    const { socialStrategy, evidence, accountModes: modes } = planningEvidenceSnapshot(strategy, reviewed, new Date().toISOString(), input.week)
    const accountModes = modes.filter(row => grant || strategy.payload.channelStudy?.active.some(channel => channel === row.channel))
    const foundation = grant ? {...strategy.payload.basis, payload:planningDiscoveryPayload(strategy.payload.basis.payload)}
      : await basis(c, ownerId, input.brandId)
    const [operatingRules, channelPolicies] = await Promise.all([listOperatingRules(c, ownerId, input.brandId), listChannelPolicies(c, ownerId, input.brandId)])
    assertBasis(foundation)
    if (input.replan) {
      const profile = await studioProfile(c, ownerId, input.brandId)
      const brief = socialStrategy.payload.proposal?.weeklyBrief
      if (!previous || !profile || !replanPilot(profile.website, input.week) || view.latest?.id !== strategy.id ||
          strategy.status !== "approved" || !brief?.audience.trim() || !brief.byChannel.length)
        throw new PlanningConflict("ამ კვირის ხელახლა დაგეგმვა მიუწვდომელია.")
      await requireCompletedWeek(c, ownerId, previous, strategy, foundation)
      // The director will set a new goal on this detached snapshot. The
      // original strategy and the paid edition stay available for undo.
      socialStrategy.payload.proposal!.weeklyBrief = { ...brief, week: input.week, goal: "" }
      socialStrategy.payload.previousProposal = null
    }
    // Execution history is not evidence of exposure or performance.
    // One current usable version per recent week; failed/rejected/superseded plans are not exposure.
    const prior = input.replan ? { rows: [] } : await c.query<Row & { posts_payload: PostsPayload | null }>(`SELECT DISTINCT ON (r.week_start) ${fields},p.payload AS posts_payload FROM weekly_planning_runs r LEFT JOIN weekly_post_batches p ON p.run_id=r.id WHERE r.brand_id=$1 AND r.owner_user_id=$3 AND r.week_start<$2::date AND r.week_start>=$2::date-28 AND r.status IN ('ready','approved')
        AND NOT EXISTS(SELECT 1 FROM brand_discovery_events e WHERE e.session_id=$4 AND e.kind='studio-fresh'
          AND r.created_at<e.created_at)
        ORDER BY r.week_start DESC,r.version DESC LIMIT 3`, [input.brandId, input.week, ownerId,strategy.payload.basis.sessionId])
    const payload: PlanningPayload = {
      ...(!grant && previous && sameKnowledgeWeek(previous,ownerId,input.brandId,input.week,foundation)
        && previous.payload.sourceRefresh ? {sourceRefresh:previous.payload.sourceRefresh} : {}),
      socialStrategy, evidence, accountModes, basis: foundation, operatingRules, channelPolicies,
      priority: input.replan ? "" : input.priority.trim(),
      revisionNote: fresh ? "აქტიური არხების ახალი სტრატეგია" : input.revisionNote?.trim() ?? "",
      previousVersion: !input.replan && !fresh && previous?.payload.plan ? summarizePlan(previous.payload.plan) : null,
      priorCopy: prior.rows.flatMap((r) => r.posts_payload ? copyTexts(r.posts_payload).map((c) => c.text) : []),
      priorWeeks: prior.rows.flatMap((r) => r.payload.plan ? [summarizePlan(r.payload.plan, r.posts_payload ?? undefined, r.status as "ready" | "approved")] : []),
      plannedOn: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tbilisi" }),
      objective: null, focus: null,
      directions: [], adaptation: [], experiment: null, review: null, plan: null,
    }
    if (input.replan) {
      // The signed audience mapping is stable within this strategy and
      // dossier revision. Its old explanation may describe a one-off topic.
      const assigned = previous!.payload.focus!
      payload.focus = {
        primaryAudienceKey: assigned.primaryAudienceKey,
        secondaryAudienceKeys: [...assigned.secondaryAudienceKeys],
        rationale: "აუდიტორია განსაზღვრულია დამტკიცებული სოციალური სტრატეგიით.",
      }
    }
    const now = new Date().toISOString() as IsoDateTime
    // Reviewing no observations is an explicit unknown state, never fabricated progress.
    for (const row of prior.rows) {
      if (!evidence.some((e) => e.week === row.week)) evidence.push({ week: row.week, reviewedAt: now, availability: "unavailable", observations: [], execution: [row.posts_payload?.copies && Object.keys(row.posts_payload.copies).length ? "ტექსტები მომზადებულია; გამოქვეყნება და აუდიტორიის რეაქცია დაუდგენელია." : "კვირის გეგმა არსებობდა; შესრულება დაუდგენელია."], unknowns: ["შედეგები არ არის მოწოდებული."], businessContext: "" })
    }
    if (!evidence.length) evidence.push({ week: input.week, reviewedAt: now, availability: "unavailable", observations: [], execution: [],
      unknowns: [input.replan ? "შედეგები არ არის მოწოდებული." : "ეს საწყისი გეგმაა; წინა შედეგები არ გვაქვს."], businessContext: "" })
    payload.founderPosts = true
    if (studioBrand()) payload.manualPostDrafts = true
    if (!grant && studioBrand()===input.brandId) {
      const preferences=await editorRules(c,ownerId,input.brandId)
      if(preferences.length)payload.editorInstructions=preferences
    }
    if (!input.replan && !fresh && previous?.payload.cadence) payload.cadence = previous.payload.cadence
    const allowed = operatingChannels(strategy.payload.proposal).filter(channel =>
      (grant || strategy.payload.channelStudy?.active.includes(channel)) &&
      channelPolicies.find(policy => policy.channel === channel)?.active !== false)
    if (!allowed.length && !input.replan) payload.cadence = { facebook: 0, instagram: 0 }
    else if (payload.cadence) for (const channel of ["facebook", "instagram", "linkedin"] as const) if (!allowed.includes(channel)) payload.cadence[channel] = 0
    if (input.replan) {
      // Only one candidate can occupy this week. Preserve the old draft, its
      // timestamps and receipts verbatim so Studio undo can reactivate it.
      await c.query("UPDATE weekly_planning_runs SET status='superseded' WHERE id=$1", [input.parentId])
    } else if (previous) {
      if (previous.status !== "approved") {
        const oldPayload = { ...previous.payload }
        if (oldPayload.plan?.state === "awaitingReview") oldPayload.plan = requestWeeklyPlanChanges(oldPayload.plan, payload.revisionNote, now).plan
        await c.query("UPDATE weekly_planning_runs SET status='changesRequested',payload=$2::jsonb,updated_at=now() WHERE id=$1", [previous.id, JSON.stringify(oldPayload)])
      }
      await event(c, previous.id, "changes-requested", { note: payload.revisionNote, replacementRunId: input.id, previousPlan: previous.payload.plan })
      await c.query("UPDATE weekly_post_batches SET status='failed',lease_token=NULL,lease_until=NULL,error=$2,updated_at=now() WHERE run_id=$1 AND status IN ('queued','running')", [previous.id, "მომზადება გაგრძელდა ახალ ვერსიაში."])
    }
    const created = await c.query<Row>(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload) VALUES($1,$2,$3,$4::date,$5,'queued','objective',$6::jsonb) RETURNING *,to_char(week_start,'YYYY-MM-DD') AS week`, [input.id, ownerId, input.brandId, input.week, nextVersion, JSON.stringify(payload)])
    await event(c, input.id, "started", { basisSessionId: foundation.sessionId, basisRevision: foundation.revision, priority: payload.priority, revisionNote: payload.revisionNote })
    if (!grant && (!input.parentId || input.replan) && studioBrand()===input.brandId) {
      const old=await c.query("SELECT objective,updated_by,updated_at::text FROM weekly_briefs WHERE brand_id=$1 AND week_start=$2 FOR UPDATE",[input.brandId,input.week])
      await event(c, input.id, "studio-start", {
        previous: old.rows[0] ?? null,
        // Only an optimistic guard for undo. Never use this historical
        // weekly_briefs value as a new planning or creative instruction.
        priority: input.replan ? old.rows[0]?.objective ?? "" : payload.priority,
        ...(input.replan ? { replanFrom: { id: input.parentId, version: input.parentVersion } } : {}),
      })
      if (input.replan) return fromRow(created.rows[0]!)
    }
    if (payload.priority) await c.query("INSERT INTO weekly_briefs(brand_id,week_start,objective,updated_by) VALUES($1,$2::date,$3,$4) ON CONFLICT(brand_id,week_start) DO UPDATE SET objective=excluded.objective,updated_by=excluded.updated_by,updated_at=now()", [input.brandId, input.week, payload.priority, ownerId])
    else await c.query("DELETE FROM weekly_briefs WHERE brand_id=$1 AND week_start=$2::date", [input.brandId, input.week])
    return fromRow(created.rows[0]!)
  }, client)
}

/** Restores the prior version only while the contextual candidate has no meaningful descendants. */
export async function revertContextualPlanningRevision(c: PoolClient, ownerId: string, brandId: string, week: string, candidateId: string, previousId: string) {
  await lockBrandWeek(c, ownerId, brandId, week)
  const rows = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE r.brand_id=$1 AND r.week_start=$2::date AND r.id=ANY($3::uuid[]) ORDER BY r.version FOR UPDATE`, [brandId, week, [previousId, candidateId]])
  const previous = rows.rows.find(row => row.id === previousId)
  const candidate = rows.rows.find(row => row.id === candidateId)
  const latest = (await c.query<{ id: string }>("SELECT id FROM weekly_planning_runs WHERE brand_id=$1 AND week_start=$2::date ORDER BY version DESC LIMIT 1", [brandId, week])).rows[0]
  if (!previous || !candidate || candidate.owner_user_id !== ownerId || latest?.id !== candidateId) throw new PlanningConflict("გეგმის შემდეგ უფრო ახალი ვერსია შეიქმნა. დაბრუნება მას გადაფარავდა.")
  if (["approved", "running"].includes(candidate.status)) throw new PlanningConflict("ახალი გეგმა უკვე დამტკიცდა ან მუშავდება; პირდაპირი დაბრუნება უსაფრთხო აღარ არის.")
  const downstream = await c.query<{ payload: PostsPayload; approved_at: Date | null }>("SELECT payload,approved_at FROM weekly_post_batches WHERE run_id=$1 FOR UPDATE", [candidateId])
  const batch = downstream.rows[0]
  const hasGeneratedContent = !!batch && (!!batch.approved_at || !!batch.payload.outline?.posts.length || Object.keys(batch.payload.copies ?? {}).length > 0)
  const assets = await c.query("SELECT 1 FROM weekly_post_assets WHERE run_id=$1 LIMIT 1", [candidateId])
  const publication = await c.query("SELECT 1 FROM social_publication_inputs WHERE source_weekly_run_id=$1 LIMIT 1", [candidateId])
  if (hasGeneratedContent || assets.rowCount || publication.rowCount) throw new PlanningConflict("ახალი ვერსიიდან უკვე შეიქმნა კონტენტი ან გამოქვეყნების სამუშაო. პირდაპირი დაბრუნება ამ შედეგს გადაფარავდა.")
  const eventRow = (await c.query<{ payload: { previousPlan?: PlanningPayload["plan"] } }>("SELECT payload FROM weekly_planning_events WHERE run_id=$1 AND kind='changes-requested' AND payload->>'replacementRunId'=$2 ORDER BY created_at DESC LIMIT 1", [previousId, candidateId])).rows[0]
  const restoredPayload = structuredClone(previous.payload)
  if (eventRow?.payload.previousPlan) restoredPayload.plan = eventRow.payload.previousPlan
  await c.query("UPDATE weekly_planning_runs SET status='superseded',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1", [candidateId])
  await c.query("UPDATE weekly_post_batches SET status='failed',lease_token=NULL,lease_until=NULL,error='კონტექსტური ცვლილება დაბრუნებულია.',updated_at=now() WHERE run_id=$1", [candidateId])
  const restoredStatus = previous.status === "approved" ? "approved" : "ready"
  await c.query("UPDATE weekly_planning_runs SET status=$2,payload=$3::jsonb,updated_at=now() WHERE id=$1", [previousId, restoredStatus, JSON.stringify(restoredPayload)])
  await event(c, candidateId, "contextual-reverted", { restoredRunId: previousId })
}

/** A cadence edit versions the plan but never re-runs brand discovery or strategy. */
export async function changeWeeklyCadence(pool: Pool, ownerId: string, id: string, parentId: string, version: number, cadence: PostCadence): Promise<PlanningRun> {
  if (!isDiscoveryId(id) || !isDiscoveryId(parentId) || !isPostCadence(cadence)) throw Error("თითოეული არხისთვის მიუთითეთ ნული ან დადებითი მთელი რიცხვი.")
  const preview = await readPlanningRun(pool, ownerId, parentId)
  if (!preview) throw Error("გეგმა ვერ მოიძებნა.")
  return transaction(pool, async (c) => {
    await budget(c, ownerId)
    await lockBrandWeek(c, ownerId, preview.brandId, preview.week)
    const duplicate = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE ${owned} AND r.id=$2`, [ownerId, id])
    if (duplicate.rows[0]) {
      const result = fromRow(duplicate.rows[0])
      if (result.brandId !== preview.brandId || result.week !== preview.week) throw Error("გეგმა ვერ მოიძებნა.")
      if (result.payload.cadence?.facebook !== cadence.facebook || result.payload.cadence?.instagram !== cadence.instagram || (result.payload.cadence?.linkedin ?? 0) !== (cadence.linkedin ?? 0)) throw new PlanningConflict("წინა ცვლილება უკვე შენახულია. გადაამოწმეთ მიმდინარე რაოდენობა და ხელახლა შეინახეთ.")
      return result
    }
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`weekly-assets:${ownerId}`])
    const latest = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE r.brand_id=$1 AND r.week_start=$2::date ORDER BY r.version DESC LIMIT 1 FOR UPDATE`, [preview.brandId, preview.week])
    const previous = latest.rows[0] ? fromRow(latest.rows[0]) : null
    if (!previous || previous.id !== parentId || previous.version !== version || !["ready", "approved"].includes(previous.status) || !previous.payload.plan || !previous.payload.review || previous.payload.review.concerns.some((v) => v.severity === "blocking")) throw new PlanningConflict("გეგმა შეიცვალა ან ჯერ დასაზუსტებელია. განაახლეთ გვერდი.")
    if ((await readStrategyView(c, ownerId, previous.brandId)).active?.id !== previous.payload.socialStrategy?.id || !previous.payload.socialStrategy) throw new PlanningConflict("ჯერ კვირის გეგმა მოქმედ სოციალურ სტრატეგიას მოარგეთ.")
    const allowed = permittedPostChannels(previous)
    if ((["facebook", "instagram", "linkedin"] as const).some((channel) => (cadence[channel] ?? 0) > 0 && !allowed.includes(channel))) throw new PlanningConflict("ეს არხი მოქმედ სტრატეგიაში გამოსაყენებელი არ არის. ჯერ სტრატეგიული რეკომენდაცია დააზუსტეთ.")
    const foundation = await basis(c, ownerId, previous.brandId)
    if (!foundation || foundation.sessionId !== previous.payload.basis.sessionId || foundation.revision !== previous.payload.basis.revision) throw new PlanningConflict("ბრენდის საფუძველი განახლდა. ჯერ კვირის გეგმა განაახლეთ.")
    await requireChannelStudy(c,ownerId,previous.brandId,previous.payload.socialStrategy)
    const batch = await c.query<{ payload: PostsPayload }>("SELECT payload FROM weekly_post_batches WHERE run_id=$1 FOR UPDATE", [parentId])
    const source = batch.rows[0]?.payload
    if (!source?.outline) throw new PlanningConflict("ჯერ პოსტების რაოდენობის რეკომენდაციას დაელოდეთ.")
    const current = source.cadence ?? countPostChannels(source.outline.posts)
    if (current.facebook === cadence.facebook && current.instagram === cadence.instagram && (current.linkedin ?? 0) === (cadence.linkedin ?? 0)) return previous
    const resized = resizePostSchedule(source, cadence)
    const now = new Date().toISOString() as IsoDateTime
    const note = `პოსტების რაოდენობა: Facebook ${cadence.facebook}, Instagram ${cadence.instagram}, LinkedIn ${cadence.linkedin ?? 0}.`
    const payload = structuredClone(previous.payload)
    payload.cadence = cadence; payload.founderPosts = true
    payload.previousVersion = summarizePlan(previous.payload.plan)
    payload.plannedOn = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tbilisi" })
    const next: PlanningRun = { ...previous, id, version: version + 1, status: "ready", step: "ready", payload, error: null, leaseUntil: null, createdAt: now, updatedAt: now }
    resized.payload.channelPlan ??= fixedChannelPlan(next)!
    payload.plan = assemblePlanningRun(next, now)
    resized.payload.outline!.posts = spreadPostDays(resized.payload.outline!.posts, next.week, payload.plannedOn)
    if (previous.status !== "approved") {
      const old = { ...previous.payload, plan: requestWeeklyPlanChanges(previous.payload.plan, note, now).plan }
      await c.query("UPDATE weekly_planning_runs SET status='changesRequested',payload=$2::jsonb,updated_at=now() WHERE id=$1", [parentId, JSON.stringify(old)])
    }
    // Invalidate a superseded worker's lease before it can save obsolete output.
    await c.query("UPDATE weekly_post_batches SET status='failed',lease_token=NULL,lease_until=NULL,error=$2,updated_at=now() WHERE run_id=$1 AND status IN ('queued','running')", [parentId, "მომზადება გაგრძელდა ახალ ვერსიაში."])
    await c.query("INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload) VALUES($1,$2,$3,$4::date,$5,'ready','ready',$6::jsonb)", [id, ownerId, next.brandId, next.week, next.version, JSON.stringify(payload)])
    const noPosts = cadenceTotal(cadence) === 0
    const step = noPosts ? "ready" : resized.needsAdditions ? "outline" : Object.keys(resized.payload.copies).length === resized.payload.outline!.posts.length ? "review" : "writing"
    await c.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES($1,$2,$3,$4::jsonb)", [id, noPosts ? "ready" : "queued", step, JSON.stringify(resized.payload)])
    const total = await c.query<{ bytes: string }>("SELECT coalesce(sum(octet_length(a.content)),0)::text bytes FROM weekly_post_assets a JOIN weekly_planning_runs r ON r.id=a.run_id WHERE r.owner_user_id=$1", [ownerId])
    let bytes = Number(total.rows[0]!.bytes)
    for (const m of resized.mapping) {
      const media = await c.query<{ slot: number; name: string; width: number; height: number; content: Buffer }>("SELECT slot,name,width,height,content FROM weekly_post_assets WHERE run_id=$1 AND post_key=$2", [parentId, m.from])
      for (const a of media.rows) {
        bytes += a.content.length
        if (bytes > 100 * 1024 * 1024) throw Error("ახალი ვერსიის გამოსახულებებისთვის საცავი არასაკმარისია. ჯერ გამოუყენებელი გამოსახულებები წაშალეთ.")
        await c.query("INSERT INTO weekly_post_assets(id,run_id,post_key,slot,name,width,height,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [randomUUID(), id, m.to, a.slot, a.name, a.width, a.height, a.content])
      }
    }
    await event(c, parentId, "changes-requested", { note, replacementRunId: id })
    await event(c, id, "started", { cadence, strategyReusedFrom: parentId, retainedPosts: resized.mapping })
    return next
  })
}

export async function claimPlanningRun(pool: Pool, ownerId: string, id: string) {
  if (!await validWeeklyChannels(pool,ownerId,id)) return null
  const token = randomUUID()
  // The strategy snapshot deliberately omits the private council and conversation.
  // Read only the approved owner's statements for this lease. They never enter the
  // planning payload, public projection, model ledger or downstream editorial jobs.
  const operation = draftOperation(ownerId)
  const result = await pool.query<Row & { notes: DirectorClarifications | null }>(`UPDATE weekly_planning_runs r
    SET status='running',lease_token=$3,lease_until=now()+interval '${OPERATOR_LEASE_MS} milliseconds',updated_at=now()
    WHERE ${owned} AND ${operation.sql} AND r.id=$2 AND (r.status='queued' OR (r.status='running' AND r.lease_until<now()))
      AND EXISTS(SELECT 1 FROM auth_user u WHERE u.id=$1 AND u."emailVerified"=true)
    RETURNING ${fields}, CASE WHEN r.payload#>>'{socialStrategy,payload,proposal,weeklyBrief,goal}'='' THEN
      (SELECT coalesce(s.payload#>'{council,clarification,notes}', '[]'::jsonb) FROM social_strategies s
       WHERE s.id::text=r.payload#>>'{socialStrategy,id}' AND s.owner_user_id=r.owner_user_id
         AND s.brand_id=r.brand_id AND s.status='approved'
         AND EXISTS(SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-start' AND e.payload?'replanFrom'))
    END AS notes`, [ownerId, id, token, ...operation.params])
  const row = result.rows[0]
  if (!row) return null
  const run = fromRow(row)
  return { run: row.notes ? { ...run, directorClarifications: row.notes } : run, token }
}
export function sameKnowledgeWeek(previous:PlanningRun,owner:string,brand:string,week:string,basis:BrandDossier) {
  const was=previous.payload.basis
  return previous.ownerId===owner && previous.brandId===brand && previous.week===week &&
    was.sessionId===basis.sessionId && was.revision===basis.revision && was.confirmedAt===basis.confirmedAt
}

// Persist before calling the planner. A failed model request can resume without
// a second crawl. An expired worker cannot replace another worker's snapshot.
export async function saveSourceRefresh(pool:Pool, run:PlanningRun, token:string, report:NonNullable<PlanningPayload["sourceRefresh"]>) {
  const saved=await pool.query(`UPDATE weekly_planning_runs r SET payload=jsonb_set(payload,'{sourceRefresh}',$6::jsonb)
    WHERE r.id=$1 AND r.owner_user_id=$2 AND r.brand_id=$3 AND r.version=$4 AND r.lease_token=$5
      AND r.lease_until>now() AND r.status='running' AND r.step='objective' AND NOT (payload ? 'sourceRefresh')`,
    [run.id,run.ownerId,run.brandId,run.version,token,JSON.stringify(report)])
  return saved.rowCount===1
}

export async function finishPlanningStep(pool: Pool, run: PlanningRun, token: string, payload: PlanningPayload, step: PlanningRun["step"]) {
  return transaction(pool, async (c) => {
    if (!await validChannelLease(c,run.id,token,[],true)) return false
    const changed = await c.query("UPDATE weekly_planning_runs SET payload=$4::jsonb,step=$5,status=$6,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=now() WHERE id=$1 AND version=$2 AND lease_token=$3 RETURNING id", [run.id, run.version, token, JSON.stringify(payload), step, step === "ready" ? "ready" : "queued"])
    if (!changed.rowCount) return false
    if (step === "ready" && payload.founderPosts && !payload.manualPostDrafts && !payload.review?.concerns.some((c) => c.severity === "blocking")) await c.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES($1,'queued','outline',$2::jsonb) ON CONFLICT(run_id) DO NOTHING", [run.id, JSON.stringify(emptyPosts())])
    if (step === "ready" && payload.cadence && !cadenceTotal(payload.cadence)) await c.query("UPDATE weekly_post_batches SET status='ready',step='ready',payload=$2::jsonb WHERE run_id=$1", [run.id, JSON.stringify({ ...emptyPosts(), cadence: payload.cadence, channelPlan: fixedChannelPlan({ ...run, payload }), outline: { summary: "ამ კვირაში პოსტები არჩეული არ არის.", cadenceReason: "მოქმედი სტრატეგიისა და შენახული რაოდენობის მიხედვით, ამ კვირაში ამ არხებზე პოსტები არ მზადდება.", channelReason: "რაოდენობის შეცვლა კვირის ტაბში შეგიძლიათ.", posts: [] }, review: { summary: "ტექსტები მოსამზადებელი არ არის.", issues: [] } })])
    await event(c, run.id, `completed:${run.step}`, { step, ...(step === "ready" ? { plan: payload.plan, review: payload.review } : {}) })
    return true
  })
}
export async function failPlanningStep(pool: Pool, run: PlanningRun, token: string, error: string) {
  await pool.query("UPDATE weekly_planning_runs SET status='failed',error=$4,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND version=$2 AND lease_token=$3", [run.id, run.version, token, error])
}
export async function recordPlanningModelRun(pool: Pool, id: string, run: BrandModelRun) {
  await pool.query("INSERT INTO weekly_planning_model_runs(id,run_id,step,prompt_version,model,input_hash,duration_ms,usage,validation_errors) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)", [run.id, id, run.step, run.promptVersion, run.model, run.inputHash, run.durationMs, JSON.stringify(run.usage), JSON.stringify(run.validationErrors)])
}
export async function retryPlanningRun(pool: Pool, ownerId: string, id: string, version: number) {
  return transaction(pool, async (c) => {
    await budget(c, ownerId)
    const found = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE ${owned} AND r.id=$2 FOR UPDATE`, [ownerId, id])
    const run = found.rows[0] ? fromRow(found.rows[0]) : null
    if (!run || run.version !== version) throw new PlanningConflict("გეგმა შეიცვალა. განაახლეთ გვერდი.")
    if (run.status !== "failed") return
    if (!freeGrant()) await requireChannelStudy(c,ownerId,run.brandId,run.payload.socialStrategy ?? null)
    await c.query("UPDATE weekly_planning_runs SET status='queued',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1", [id])
    await event(c, id, "retried", { step: run.step })
  })
}
export async function resolvePreparation(pool: Pool, ownerId: string, id: string, version: number, revision: string, text: string | null) {
  const preview = await readPlanningRun(pool, ownerId, id)
  if (!preview) throw new Error("გეგმა ვერ მოიძებნა.")
  return transaction(pool, async c => {
    await lockBrandWeek(c, ownerId, preview.brandId, preview.week)
    const found = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r
      WHERE ${owned} AND ${currentWeeklyOperation} AND r.id=$2 AND r.version=$3 AND r.status IN ('ready','approved')
      AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version)
      FOR UPDATE`, [ownerId, id, version])
    const run = found.rows[0] && fromRow(found.rows[0])
    const current = await basis(c, ownerId, preview.brandId)
    if (!run || current?.sessionId !== run.payload.basis.sessionId || current.revision !== run.payload.basis.revision)
      throw new PlanningConflict("გეგმა ან ბრენდის ცოდნა შეიცვალა. განაახლეთ გვერდი.")
    const result = await c.query<{ payload: PostsPayload; approved_at: Date | null }>(
      "SELECT payload,approved_at FROM weekly_post_batches WHERE run_id=$1 AND status='ready' FOR UPDATE", [id])
    const batch = result.rows[0]
    if (!batch || (text === null && batch.approved_at)) throw new PlanningConflict("დადასტურებული პოსტის შესაცვლელად შექმენით ახალი ვერსია.")
    const evidence = recordPreparation(run, batch.payload, await listPostAssets(c, ownerId, id), revision, text)
    if (!evidence) throw new PlanningConflict("პირობა ან პოსტი შეიცვალა. გადაამოწმეთ მიმდინარე ვერსია.")
    await c.query("UPDATE weekly_post_batches SET payload=jsonb_set(payload,'{preparationEvidence}',$2::jsonb), updated_at=now() WHERE run_id=$1", [id, JSON.stringify(evidence)])
  })
}

export async function approvePlanningRun(pool: Pool, ownerId: string, id: string, version: number): Promise<void> {
  const preview = await readPlanningRun(pool, ownerId, id)
  if (!preview) throw new Error("გეგმა ვერ მოიძებნა.")
  return transaction(pool, async (c) => {
    await lockBrandWeek(c, ownerId, preview.brandId, preview.week)
    const found = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE ${owned} AND r.id=$2 FOR UPDATE`, [ownerId, id])
    const run = found.rows[0] ? fromRow(found.rows[0]) : null
    if (!run || run.version !== version) throw new PlanningConflict("გეგმის ვერსია შეიცვალა. განაახლეთ გვერდი.")
    await assertEditorSettled(c,id)
    if ((await readStrategyView(c, ownerId, run.brandId)).active?.id !== run.payload.socialStrategy?.id || !run.payload.socialStrategy) throw new PlanningConflict("ჯერ კვირის გეგმა მოქმედ სოციალურ სტრატეგიას მოარგეთ.")
    const posts = await c.query<{ status: string; payload: PostsPayload; approved_at: Date | null }>("SELECT status,payload,approved_at FROM weekly_post_batches WHERE run_id=$1 FOR UPDATE", [id])
    if((await c.query("SELECT 1 FROM weekly_planning_events WHERE run_id=$1 AND kind='studio-order'",[id])).rowCount)
      throw new PlanningConflict("მომზადებული პოსტები ცალკე განიხილე.")
    if (run.status === "approved" && (!posts.rowCount || posts.rows[0]?.approved_at)) return
    const channels = posts.rows[0]?.payload.outline?.posts.flatMap(post => post.channels.map(item => item.channel)) ?? []
    if (!await validWeeklyChannels(c,ownerId,id,channels)) throw new PlanningConflict("მიერთებული არხები შეიცვალა. განაახლეთ სტრატეგია.")
    const latest = await c.query<{ id: string }>("SELECT id FROM weekly_planning_runs WHERE brand_id=$1 AND week_start=$2::date ORDER BY version DESC LIMIT 1", [run.brandId, run.week])
    if (latest.rows[0]?.id !== id || !["ready", "approved"].includes(run.status) || !run.payload.plan || !run.payload.review) throw new PlanningConflict("მხოლოდ დასრულებული მიმდინარე ვერსიის დადასტურებაა შესაძლებელი.")
    const current = await basis(c, ownerId, run.brandId)
    if (current?.sessionId !== run.payload.basis.sessionId || current.revision !== run.payload.basis.revision) throw new PlanningConflict("ბრენდის საფუძველი განახლდა. ჯერ გეგმა ახალ ცოდნაზე განაახლეთ.")
    if (run.payload.review.concerns.some((issue) => issue.severity === "blocking")) throw new PlanningConflict("ჯერ გეგმის შემოწმებისას აღმოჩენილი საკითხები დააზუსტეთ.")
    if ((run.payload.founderPosts || posts.rowCount) && (posts.rows[0]?.status !== "ready" || !posts.rows[0].payload.review || posts.rows[0].payload.review.issues.some((i) => i.severity === "blocking"))) throw new PlanningConflict("ჯერ პოსტების ტექსტების მომზადება და შემოწმება დაასრულეთ.")
    if (posts.rows[0]?.payload.heldConcepts?.length && !posts.rows[0].payload.outline?.posts.length)
      throw new PlanningConflict("ყველა ჩანაფიქრი გადადებულია. ჯერ მოამზადეთ პოსტი ან შეცვალეთ რაოდენობა.")
    const now = new Date().toISOString() as IsoDateTime
    if (posts.rowCount) {
      const preparation = preparationView(run, posts.rows[0]!.payload, await listPostAssets(c, ownerId, id), now)
      if (preparation.some(t => !t.answer)) throw new PlanningConflict("ჯერ გადაამოწმეთ პოსტების მოსამზადებელი პირობები.")
      await c.query("UPDATE weekly_post_batches SET approved_at=$3::timestamptz,approved_by_user_id=$2,updated_at=now() WHERE run_id=$1", [id, ownerId, now])
      await approveWeeklyVideos(c,run,posts.rows[0]!.payload)
      await event(c, id, "posts-approved", { decidedBy: ownerId, posts: posts.rows[0]!.payload })
    }
    if (run.status === "approved") return
    const prior = await c.query<Row>(`SELECT ${fields} FROM weekly_planning_runs r WHERE r.brand_id=$1 AND r.week_start=$2::date AND r.id<>$3 AND r.status IN ('approved','changesRequested') FOR UPDATE`, [run.brandId, run.week, id])
    for (const row of prior.rows) {
      const old = fromRow(row)
      if (old.payload.plan && ["approved", "changesRequested"].includes(old.payload.plan.state)) old.payload.plan = supersedeWeeklyPlan(old.payload.plan, now)
      await c.query("UPDATE weekly_planning_runs SET status='superseded',payload=$2::jsonb,updated_at=now() WHERE id=$1", [old.id, JSON.stringify(old.payload)])
    }
    const approval = approveWeeklyPlan(run.payload.plan, now)
    await c.query("UPDATE weekly_planning_runs SET status='approved',payload=$2::jsonb,updated_at=now() WHERE id=$1", [id, JSON.stringify({ ...run.payload, plan: approval.plan })])
    await event(c, id, "approved", { ...approval.decision, decidedBy: ownerId })
  })
}
