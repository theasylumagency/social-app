import type { DirectorReply } from "../../blueprints/social/strategy/director-dialogue"
import { requireChannelStudy } from "./channel-study"
import type { Pool, PoolClient } from "pg"
import { randomUUID } from "node:crypto"
import { assertStrategyRevision, type SocialStrategy, type StrategyPayload, type StrategyView, type WeekEvidence } from "../../blueprints/social/strategy/model"
import { currentProposal, intakeLocations, type LocationSummary } from "../../blueprints/social/strategy/language"
import { modelWeeks, validateCaseReview } from "../../blueprints/social/strategy/small-account"
import { currentWeek, isWeek } from "../../application/dashboard/model"
import { readDiscovery, readBrandDossier } from "./brand-discovery-store"
import { OPERATOR_LEASE_MS } from "../models/runtime-policy"
import { hasDraftSubscription as hasSubscription, studioBrand, freeGrant } from "./studio-access"

type Row = { id: string; brand_id: string; owner_user_id: string; revision: number; status: SocialStrategy["status"]; payload: StrategyPayload; error: string | null; created_at: Date; updated_at: Date }
const owned = "s.owner_user_id=$1 AND EXISTS(SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=s.brand_id AND w.owner_user_id=$1)"
const fromRow = (r: Row): SocialStrategy => ({ id: r.id, brandId: r.brand_id, ownerId: r.owner_user_id, revision: r.revision, status: r.status, payload: { ...r.payload, proposal: currentProposal(r.payload.proposal), previousProposal: currentProposal(r.payload.previousProposal) }, error: r.error, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() })
export async function readStrategyView(pool: Pool | PoolClient, ownerId: string, brandId: string): Promise<StrategyView> {
  const r = await pool.query<Row>(`SELECT s.* FROM social_strategies s WHERE ${owned} AND s.brand_id=$2 AND s.payload->>'studioReverted' IS DISTINCT FROM 'true' ORDER BY revision DESC LIMIT 30`, [ownerId, brandId])
  const active = r.rows.find((r) => r.status === "approved")
  // The approved version may predate the latest 30 revisions.
  const approved = active ?? (await pool.query<Row>(`SELECT s.* FROM social_strategies s WHERE ${owned} AND s.brand_id=$2 AND s.status='approved'`, [ownerId, brandId])).rows[0]
  return { latest: r.rows[0] ? fromRow(r.rows[0]) : null, active: approved ? fromRow(approved) : null, legacy: !r.rowCount }
}
export async function strategyTransaction<T>(pool: Pool, ownerId: string, brandId: string, fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    const access = await c.query("SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=$1 AND w.owner_user_id=$2", [brandId, ownerId])
    if (!access.rowCount || !await hasSubscription(c, ownerId, brandId)) throw Error("ბრენდის წვდომა ან გამოწერა არ არის აქტიური.")
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`brand-confirm:${brandId}`])
    const result = await fn(c); await c.query("COMMIT"); return result
  } catch (error) { await c.query("ROLLBACK"); throw error } finally { c.release() }
}
export async function proposeStrategy(pool: Pool, ownerId: string, input: { id: string; brandId: string; parentId?: string; reason?: unknown; comment?: unknown; beforeProfiles?: boolean
  dialogue?: { turnId:string; lease:string; response:DirectorReply }
}) {
  const grant = freeGrant()
  const open = grant && grant.id===input.id ? await readDiscovery(pool,ownerId,input.id) : null
  // A proposal may be modelled before confirmation. Never write a fictitious owner approval.
  const basis = grant ? (open && open.brandId===input.brandId && (open.status==="ready" || input.beforeProfiles && open.status==="queued") ? {
    sessionId:open.id, revision:open.revision, confirmedAt:"", payload:open.payload
  } : null) : await readBrandDossier(pool, ownerId, input.brandId)
  // Only a leased free study may propose before the communication profiles exist.
  if (!basis?.payload.understanding || !basis.payload.envelope && !(grant && input.beforeProfiles)) throw Error("ჯერ ბრენდის საფუძველი დაადასტურეთ.")
  return strategyTransaction(pool, ownerId, input.brandId, async (c) => {
    const duplicate = await c.query<Row>(`SELECT s.* FROM social_strategies s WHERE ${owned} AND s.id=$2 AND s.brand_id=$3`, [ownerId, input.id, input.brandId])
    if (duplicate.rowCount) return fromRow(duplicate.rows[0]!)
    const view = await readStrategyView(c, ownerId, input.brandId)
    const state = grant ? null : await requireChannelStudy(c,ownerId,input.brandId)
    if (state && (state.basis.sessionId !== basis.sessionId || state.basis.revision !== basis.revision))
      throw Error("ბრენდის მონაცემები შეიცვალა. განაახლეთ გვერდი.")
    // A completed free report is a source for the paid team, never its final judgement.
    const paidStudio = !grant && studioBrand() === input.brandId
    const replacingPreview = !!state && !input.parentId && !!view.latest &&
      view.latest.payload.channelStudy?.key !== state.report.key
    if (!input.parentId && view.latest && !replacingPreview) return view.latest
    if (input.parentId && (view.latest?.id !== input.parentId || ["queued", "running"].includes(view.latest.status))) throw Error("სტრატეგია შეიცვალა ან ჯერ მზადდება. განაახლეთ გვერდი.")
    if (view.latest && !replacingPreview) assertStrategyRevision(view.latest.status === "approved" ? view.active : null, input.reason, input.comment)
    const count = await c.query<{ n: number }>("SELECT count(*)::int n FROM social_strategies WHERE owner_user_id=$1 AND created_at>now()-interval '1 hour'", [ownerId])
    if (count.rows[0]!.n >= 8) throw Error("ბოლო საათში ბევრი რეკომენდაცია მოითხოვეთ. სცადეთ მოგვიანებით.")
    const payload: StrategyPayload = { ...(paidStudio ? { council: {} } : {}), ...(state ? {channelStudy:state.report} : {}), basis:state?.basis ?? basis, sources: null, proposal: null, previousProposal: replacingPreview ? null : view.latest?.payload.proposal ?? view.latest?.payload.previousProposal ?? null, reason: view.latest && !replacingPreview ? input.reason as StrategyPayload["reason"] : null, comment: typeof input.comment === "string" ? input.comment.trim() : "", approvedAt: null }
    const dialogue=input.dialogue
    const parent=view.latest
    if (dialogue) {
      if (!paidStudio || !parent || !input.parentId || dialogue.response.decision!=="revise" ||
          !dialogue.response.reason || parent.status!=="proposed" && parent.status!=="approved" ||
          (parent.status==="approved" ? dialogue.response.reason : "founderFeedback")!==input.reason)
        throw Error("Invalid strategy dialogue")
      const history=parent.payload.conversation ?? []
      const last=history.at(-1)
      if (!last || last.status!=="pending" || last.id!==dialogue.turnId || last.revision!==parent.revision)
        throw Error("Director turn changed")
      // Moving the pending exchange into the new draft and creating that draft
      // must commit together. Undo restores the prior, unlocked conversation.
      const prior=history.slice(0,-1)
      const moved=await c.query(`UPDATE social_strategies SET
        payload=jsonb_set(payload,'{conversation}',$5::jsonb), lease_token=NULL,lease_until=NULL,
        updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
        WHERE id=$1 AND brand_id=$2 AND owner_user_id=$3 AND lease_token=$4 AND lease_until>now()
          AND status=$6 AND payload#>>'{conversation,-1,id}'=$7`,
        [parent.id,input.brandId,ownerId,dialogue.lease,JSON.stringify(prior),parent.status,last.id])
      if (!moved.rowCount) throw Error("Director lease expired")
      payload.conversation=[...prior,{...last,status:"done",decision:"revise",reply:dialogue.response.reply}]
      payload.comment=last.question
    } else if (!replacingPreview && parent?.payload.conversation?.at(-1)?.status==="pending") {
      throw Error("Director reply in progress")
    }
    if (input.parentId && payload.council && (payload.reason==="founderFeedback" || dialogue)) {
      // Re-check under the same lock as approval. A delayed comment cannot
      // revise an accepted draft, a changed account set or another dossier.
      if (!parent || (parent.status!=="proposed" && !(dialogue && parent.status==="approved")) ||
          !parent.payload.proposal || !state ||
          parent.payload.channelStudy?.key!==state.report.key ||
          parent.payload.basis.sessionId!==state.basis.sessionId || parent.payload.basis.revision!==state.basis.revision)
        throw Error("სტრატეგიის საფუძველი შეიცვალა. განაახლეთ გვერდი.")
      const previous=parent.payload.council
      const turns=payload.conversation ?? []
      let first=turns.length-1
      while(first>0 && turns[first-1]?.decision==="clarify" && turns[first-1]?.revision===parent.revision) first--
      const notes=turns.length ? turns.slice(first).map(t=>({source:"owner" as const,receivedAt:t.askedAt,statement:t.question})) :
        [{source:"owner" as const,receivedAt:new Date().toISOString(),statement:payload.comment}]
      // The request belongs to this leased revision only. Never inherit it with the owner's notes.
      const consultation=dialogue?.response.brandConsultation
      payload.council.clarification={
        ...(dialogue ? {directorBrief:dialogue.response.brief} : {}),
        ...(consultation==="rebrand" || consultation==="repositioning" ? {brandConsultation:consultation} : {}),
        parentRevision:parent.revision,
        ...(previous?.decision?{previousDecision:{spend:previous.decision.spend,reviewWhen:previous.decision.reviewWhen}}:{}),
        notes:[...(previous?.clarification?.notes ?? []), ...notes],
      }
    }
    const created = await c.query<Row>("INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload) VALUES($1,$2,$3,$4,'queued',$5::jsonb) RETURNING *", [input.id, input.brandId, ownerId, (await c.query("SELECT coalesce(max(revision),0)+1 AS n FROM social_strategies WHERE brand_id=$1",[input.brandId])).rows[0].n, JSON.stringify(payload)])
    return fromRow(created.rows[0]!)
  })
}
export async function approveStrategy(pool: Pool, ownerId: string, brandId: string, id: string, revision: number) {
  return strategyTransaction(pool, ownerId, brandId, async (c) => {
    const view = await readStrategyView(c, ownerId, brandId)
    const s = view.latest
    if (!s || s.id !== id || s.revision !== revision || !["proposed", "approved"].includes(s.status) || !s.payload.proposal) throw Error("დასადასტურებელი რეკომენდაცია შეიცვალა.")
    if (s.status === "approved") return
    if (s.payload.conversation?.at(-1)?.status==="pending") throw Error("დაელოდეთ დირექტორის პასუხს.")
    const { report } = await requireChannelStudy(c,ownerId,brandId,s)
    if (s.payload.proposal.channels.some(row => !report.active.some(channel => row.channel===channel)))
      throw Error("სტრატეგიაში დაუკავშირებელი არხია. განაახლეთ რეკომენდაცია.")
    const basis = await c.query<{ session_id: string; revision: number }>("SELECT session_id,revision FROM brand_dossiers WHERE brand_id=$1 ORDER BY id DESC LIMIT 1", [brandId])
    if (basis.rows[0]?.session_id !== s.payload.basis.sessionId || basis.rows[0]?.revision !== s.payload.basis.revision) throw Error("ბრენდის საფუძველი შეიცვალა. განაახლეთ რეკომენდაცია ახალი მტკიცებულებით.")
    await c.query("UPDATE social_strategies SET status='superseded',updated_at=now() WHERE brand_id=$1 AND status='approved'", [brandId])
    s.payload.approvedAt = new Date().toISOString()
    await c.query("UPDATE social_strategies SET status='approved',payload=$2::jsonb,updated_at=now() WHERE id=$1", [id, JSON.stringify(s.payload)])
    // Fence outstanding work based on the old goal; retain its completed artifacts for review.
    await c.query("UPDATE weekly_planning_runs SET status='failed',lease_token=NULL,lease_until=NULL,error=$3,updated_at=now() WHERE brand_id=$1 AND (payload#>>'{socialStrategy,id}') IS DISTINCT FROM $2 AND status IN ('queued','running')", [brandId, id, "სტრატეგიული მიზანი შეიცვალა. კვირის გეგმა ახალი სტრატეგიით დააზუსტეთ."])
    await c.query("UPDATE weekly_post_batches p SET status='failed',lease_token=NULL,lease_until=NULL,error=$3,updated_at=now() FROM weekly_planning_runs r WHERE r.id=p.run_id AND r.brand_id=$1 AND (r.payload#>>'{socialStrategy,id}') IS DISTINCT FROM $2 AND p.status IN ('queued','running')", [brandId, id, "სტრატეგიული მიზანი შეიცვალა. დასრულებული ტექსტები შენარჩუნებულია; კვირის გეგმა დააზუსტეთ."])
  })
}
export async function retryStrategy(pool: Pool, ownerId: string, brandId: string, id: string) {
  return strategyTransaction(pool, ownerId, brandId, async (c) => {
    const view = await readStrategyView(c, ownerId, brandId)
    if (view.latest?.id !== id || view.latest.status !== "failed") throw Error("განაახლეთ სტრატეგიის გვერდი.")
    if (!freeGrant()) await requireChannelStudy(c,ownerId,brandId,view.latest)
    await c.query("UPDATE social_strategies SET status='queued',error=NULL,updated_at=now() WHERE id=$1", [id])
  })
}
export async function claimStrategy(pool: Pool, ownerId: string, id: string) {
  if (!await hasSubscription(pool, ownerId)) return null
  const token = randomUUID()
  const r = await pool.query<Row>(`UPDATE social_strategies s SET status='running',lease_token=$3,lease_until=now()+($4*interval '1 millisecond'),updated_at=now() WHERE ${owned} AND s.id=$2 AND ($5::text IS NULL OR s.brand_id=$5) AND (s.status='queued' OR (s.status='running' AND s.lease_until<now())) RETURNING s.*`, [ownerId, id, token, OPERATOR_LEASE_MS, studioBrand() ?? null])
  return r.rows[0] ? { strategy: fromRow(r.rows[0]), token } : null
}
// General readers include Results and its contextual-note interpreter.
// Keep that existing interface safe even if a caller forwards it verbatim.
export async function readWeekEvidence(pool: Pool | PoolClient, ownerId: string, brandId: string): Promise<WeekEvidence[]> {
  return modelWeeks(await readPrivatePlanningReviews(pool, ownerId, brandId))
}

// For server-side aggregation only. Never forward these rows to a model or a view.
export async function readPrivatePlanningReviews(pool: Pool | PoolClient, ownerId: string, brandId: string, sessionId?:string): Promise<WeekEvidence[]> {
  const r = await pool.query<{ payload: WeekEvidence }>(`SELECT r.payload FROM social_week_reviews r JOIN brands b ON b.id=r.brand_id
    JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1 AND b.id=$2
      AND NOT EXISTS (SELECT 1 FROM brand_discovery_events e WHERE e.session_id=$3 AND e.kind='studio-fresh'
        AND r.reviewed_at<e.created_at) ORDER BY r.week_start DESC LIMIT 8`, [ownerId,brandId,sessionId??null])
  return r.rows.map(({ payload }) => projectReview(payload))
}
// Keep owner-only evidence in the review table. Neither raw snapshots nor
// case notes are part of the public research, model prompt or content plan.
function projectReview(row: WeekEvidence): WeekEvidence {
  const { week, reviewedAt, availability, observations, execution, unknowns, businessContext } = row
  return { week, reviewedAt, availability, observations, execution, unknowns, businessContext,
    ...(row.followerLocations ? { followerLocations: row.followerLocations } : {}),
    ...(row.channelReviews ? { channelReviews: row.channelReviews } : {}),
    ...(row.inquiries ? { inquiries: row.inquiries } : {}) }
}

export async function saveWeekEvidence(pool: Pool, ownerId: string, brandId: string, evidence: WeekEvidence,
  origin: LocationSummary["source"] = "client_screenshot") {
  return writeReview(pool, ownerId, brandId, evidence.week, evidence, origin)
}

export type OwnerInsights = Pick<WeekEvidence, "week" | "inquiries" | "channelReviews" | "followerLocations"> & { expectedReviewedAt?: string | null }
export class ReviewConflict extends Error {
  constructor() { super("კვირის მონაცემები შეიცვალა. განაახლეთ ჩანაწერი და სცადეთ ხელახლა.") }
}

export async function readOwnerInsights(pool: Pool, ownerId: string, brandId: string, week: string) {
  if (!isWeek(week) || week > currentWeek()) throw Error("გადაამოწმეთ კვირის თარიღი.")
  const r = await pool.query<{ payload: WeekEvidence | null }>(
    "SELECT r.payload FROM brands b JOIN workspaces w ON w.id=b.workspace_id LEFT JOIN social_week_reviews r ON r.brand_id=b.id AND r.week_start=$3 WHERE w.owner_user_id=$1 AND b.id=$2",
    [ownerId, brandId, week])
  if (!r.rowCount) return null
  const data = r.rows[0]?.payload
  return { week, reviewedAt: data?.reviewedAt ?? null, followerLocations: data?.followerLocations ?? [],
    inquiries: data?.inquiries ?? [], channelReviews: data?.channelReviews ?? [] }
}

export async function saveOwnerInsights(pool: Pool, ownerId: string, brandId: string, input: OwnerInsights) {
  if (!input || ![input.channelReviews, input.inquiries, input.followerLocations].some(list => Array.isArray(list) && list.length))
    throw Error("მიუთითეთ კვირის მონაცემი.")
  return writeReview(pool, ownerId, brandId, input.week, {
    week: input.week, expectedReviewedAt: input.expectedReviewedAt ?? null,
    ...(input.followerLocations !== undefined ? { followerLocations: input.followerLocations } : {}),
    ...(input.inquiries !== undefined ? { inquiries: input.inquiries } : {}),
    ...(input.channelReviews !== undefined ? { channelReviews: input.channelReviews } : {}),
  }, "client_screenshot")
}

function writeReview(pool: Pool, ownerId: string, brandId: string, week: string, evidence: WeekEvidence | OwnerInsights,
  origin: LocationSummary["source"]) {
  if (!isWeek(week) || week > currentWeek()) throw Error("მომავალი კვირის შედეგებს ჯერ ვერ შევაფასებთ.")
  return strategyTransaction(pool, ownerId, brandId, async (c) => {
    const row = await c.query<{ payload: WeekEvidence }>("SELECT payload FROM social_week_reviews WHERE brand_id=$1 AND week_start=$2 FOR UPDATE", [brandId, week])
    const reviewedAt = new Date(Math.max(Date.now(), (Date.parse(row.rows[0]?.payload.reviewedAt ?? "") || 0) + 1)).toISOString()
    const saved = prepareReview(row.rows[0]?.payload, evidence, reviewedAt, origin)
    await c.query("INSERT INTO social_week_reviews(brand_id,week_start,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT(brand_id,week_start) DO UPDATE SET payload=excluded.payload,reviewed_at=now()", [brandId, week, JSON.stringify(saved)])
    return reviewedAt
  })
}

function mergeRows<T>(previous: T[] = [], incoming: T[] = [], key: (row: T) => string) {
  const rows = new Map(previous.map(row => [key(row), row]))
  for (const row of incoming) rows.set(key(row), row)
  return [...rows.values()]
}

export function prepareReview(previous: WeekEvidence | undefined, evidence: WeekEvidence | OwnerInsights,
  reviewedAt: string, origin: LocationSummary["source"] = "client_screenshot") {
  if (previous && previous.week !== evidence.week) throw new ReviewConflict()
  if (!("observations" in evidence) && (evidence.expectedReviewedAt ?? null) !== (previous?.reviewedAt ?? null))
    throw new ReviewConflict()
  const current = "observations" in evidence ? evidence : previous
  const base: WeekEvidence = { week: evidence.week, reviewedAt, availability: "unavailable",
    observations: current?.observations ?? [], execution: current?.execution ?? [],
    unknowns: current?.unknowns ?? [], businessContext: current?.businessContext ?? "" }
  const added = intakeLocations(evidence.followerLocations, reviewedAt.slice(0,10), origin)
  validateCaseReview({ ...base, ...evidence })
  for (const sample of added) {
    const prev = previous?.followerLocations?.find(item => item.profileUrl === sample.profileUrl && item.source === sample.source)
    if (prev && prev.asOf > sample.asOf) throw new ReviewConflict()
  }
  for (const entry of evidence.inquiries ?? []) {
    const prev = previous?.inquiries?.find(item => item.caseRef === entry.caseRef)
    if (prev && (prev.contactRef !== entry.contactRef || prev.channel !== entry.channel)) throw new ReviewConflict()
  }
  const locations = mergeRows(previous?.followerLocations, added, row => row.source + ":" + row.profileUrl)
  const inquiries = mergeRows(previous?.inquiries, evidence.inquiries, row => row.caseRef)
  const reviews = mergeRows(previous?.channelReviews, evidence.channelReviews, row => row.channel)
  if (locations.length > 20) throw Error("გადაამოწმეთ ანგარიშების რაოდენობა.")
  if (locations.length) base.followerLocations = locations
  if (inquiries.length) base.inquiries = inquiries
  if (reviews.length) base.channelReviews = reviews
  validateCaseReview(base)
  if (base.observations.length || locations.length || inquiries.length || reviews.length) base.availability = "available"
  return base
}
