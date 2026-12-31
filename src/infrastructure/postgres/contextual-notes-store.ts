import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import { createHash, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { currentWeek } from "../../application/dashboard/model"
import { contextDocuments } from "../../application/team/context-documents"
import { decideNote, interpretChannelPolicy, interpretOperatingRule, targetHash, INTERPRETATION_SCHEMA, INTERPRETER_PROMPT, type Decision, type Interpretation, type NoteContext, type NoteEntry } from "../../application/contextual-notes/model"
import { createBrandReasoner, type BrandReasoner } from "../models/brand-reasoning"
import { contextLoader } from "./team-context-cache"
import { freeGrant } from "./studio-access"
import { readBrandDossier, saveDiscoveryDraft } from "./brand-discovery-store"
import { beginWeeklyPlanning, readPlanningView, revertContextualPlanningRevision } from "./weekly-planning-store"
import { readStrategyView } from "./social-strategy-store"
import { hasSubscription } from "./subscription-store"
import { POST_COPY_SCHEMA, validatePostCopy, type PostCopy, type PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { applicablePostOperatingRules, postJob, validateVariantOperatingRules } from "../../blueprints/social/weekly-planning/post-context"
import type { PlanningRun, PlanningView } from "../../blueprints/social/weekly-planning/model"
import type { BrandDossier } from "../../blueprints/social/brand-discovery/model"
import type { SocialStrategy } from "../../blueprints/social/strategy/model"
import { PostgresSocialAnalyticsStore } from "./social-analytics-store"
import { readConnectionAccounts } from "../../application/social-connections/view"
import { PostgresSocialConnectionsStore } from "./social-connections-store"
import { readWeekEvidence } from "./social-strategy-store"
import { activateOperatingRule, listChannelPolicies, listOperatingRules, revertChannelPolicy, revertOperatingRule, setChannelPolicy } from "./operating-policy-store"
import { operatingRuleEnforcement, type OperatingRuleDraft, type SocialChannel } from "../../core/domain/operating-policy"

type Snapshot = {
  // Legacy fields remain readable for notes created before migration 0019.
  run?: PlanningRun | null; dossier?: BrandDossier | null; posts?: PostsPayload | null; postCopy?: PostCopy; revisedCopy?: PostCopy
  plan?: { runId: string; version: number; status: PlanningRun["status"]; updatedAt: string; priority: string; payloadHash: string }
  brand?: { sessionId: string; revision: number; inputNotesHash: string }
  post?: { runId: string; postKey: string; channel: SocialChannel; batchUpdatedAt: string; before: PostCopy; after?: PostCopy }
  rule?: OperatingRuleDraft
  channelPolicy?: { channel: SocialChannel; active: boolean; previousActive: boolean; affectedFuture: number; unresolved: number }
}
type Result = { targetUrl: string; canUndo: boolean; targetId: string; before?: PostCopy; after?: PostCopy; previousId?: string; ruleId?: string; policyEventId?: string | null; policyRevision?: number; cancelledSchedules?: number; unresolvedSchedules?: number }
type Row = { id: string; owner_user_id: string; brand_id: string; context: NoteContext; raw_text: string; input_source: NoteEntry["source"]; status: NoteEntry["status"]; message: string; interpretation: Interpretation | null; decision: Decision | null; snapshot: Snapshot | null; result: Result | null; created_at: Date; updated_at: Date }
const owned = "n.owner_user_id=$1 AND EXISTS(SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=n.brand_id AND w.owner_user_id=$1)"
// PostgreSQL jsonb canonicalizes key order; equality must not depend on insertion order.
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value) ?? "undefined").digest("hex")
const requestContextIdentity = (context: NoteContext) => ({ ...context, target: context.target ? { type: context.target.type, id: context.target.id, version: context.target.version } : null })
const publicNote = (r: Row): NoteEntry => {
  const expired = r.status === "processing" && Date.now() - r.created_at.getTime() > 300_000
  return { id: r.id, text: r.raw_text, source: r.input_source, context: r.context, status: expired ? "failed" : r.status, message: expired ? "დამუშავების დრო ამოიწურა. შენიშვნა შენახულია; ხელახლა სცადეთ." : r.message, createdAt: r.created_at.toISOString(), canUndo: r.status === "applied" && !!r.result?.canUndo, targetUrl: r.result?.targetUrl ?? null, meanings: r.interpretation?.statements.map(s => s.meaning) ?? [] }
}
async function transaction<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect()
  try { await c.query("BEGIN"); const result = await fn(c); await c.query("COMMIT"); return result }
  catch (error) { await c.query("ROLLBACK"); throw error } finally { c.release() }
}
type ChannelImpact = { affectedFuture: number; unresolved: number }
async function channelImpact(db: Pool | PoolClient, brandId: string, channel: SocialChannel): Promise<ChannelImpact> {
  const row = (await db.query<{ affected_future: number; unresolved: number }>(`
    WITH latest_event AS (SELECT DISTINCT ON (schedule_id) schedule_id,event_type,publish_at FROM social_content_schedule_events ORDER BY schedule_id,revision DESC),
    latest_attempt AS (SELECT DISTINCT ON (schedule_id) id,schedule_id,attempt_number FROM social_publish_attempts ORDER BY schedule_id,attempt_number DESC),
    terminal AS (SELECT a.schedule_id,r.status FROM latest_attempt a LEFT JOIN social_publish_results r ON r.attempt_id=a.id),
    reconciled AS (SELECT DISTINCT ON (a.schedule_id) a.schedule_id,c.status FROM latest_attempt a JOIN social_publish_reconciliations c ON c.attempt_id=a.id ORDER BY a.schedule_id,c.checked_at DESC,c.id DESC),
    candidates AS (SELECT s.id,a.id AS attempt_id,t.status,r.status AS reconciliation_status FROM social_content_schedules s
      LEFT JOIN latest_event e ON e.schedule_id=s.id LEFT JOIN latest_attempt a ON a.schedule_id=s.id LEFT JOIN terminal t ON t.schedule_id=s.id LEFT JOIN reconciled r ON r.schedule_id=s.id
      WHERE s.brand_id=$1 AND s.channel=$2 AND coalesce(e.event_type,'rescheduled')<>'cancelled' AND coalesce(e.publish_at,s.publish_at)>now())
    SELECT count(*)::int affected_future,
      count(*) FILTER (WHERE attempt_id IS NOT NULL AND (status IS NULL OR (status='unknownOutcome' AND coalesce(reconciliation_status,'') NOT IN ('publicationFound','confirmedAbsent','publicationFailed'))))::int unresolved
    FROM candidates`, [brandId, channel])).rows[0]
  return { affectedFuture: row?.affected_future ?? 0, unresolved: row?.unresolved ?? 0 }
}

async function cancelSafeFutureSchedules(c: PoolClient, ownerId: string, brandId: string, channel: SocialChannel) {
  const rows = await c.query<{ id: string; revision: number; publish_at: Date; attempt_id: string | null; result_status: string | null; reconciliation_status: string | null }>(`
    WITH latest_event AS (SELECT DISTINCT ON (schedule_id) schedule_id,event_type,publish_at,revision FROM social_content_schedule_events ORDER BY schedule_id,revision DESC),
    latest_attempt AS (SELECT DISTINCT ON (schedule_id) id,schedule_id,attempt_number FROM social_publish_attempts ORDER BY schedule_id,attempt_number DESC),
    terminal AS (SELECT a.schedule_id,r.status FROM latest_attempt a LEFT JOIN social_publish_results r ON r.attempt_id=a.id),
    reconciled AS (SELECT DISTINCT ON (a.schedule_id) a.schedule_id,c.status FROM latest_attempt a JOIN social_publish_reconciliations c ON c.attempt_id=a.id ORDER BY a.schedule_id,c.checked_at DESC,c.id DESC)
    SELECT s.id,coalesce(e.revision,0)::int revision,coalesce(e.publish_at,s.publish_at) publish_at,a.id attempt_id,t.status result_status,r.status reconciliation_status
    FROM social_content_schedules s LEFT JOIN latest_event e ON e.schedule_id=s.id LEFT JOIN latest_attempt a ON a.schedule_id=s.id
      LEFT JOIN terminal t ON t.schedule_id=s.id LEFT JOIN reconciled r ON r.schedule_id=s.id
    WHERE s.brand_id=$1 AND s.channel=$2 AND coalesce(e.event_type,'rescheduled')<>'cancelled' AND coalesce(e.publish_at,s.publish_at)>now()
    FOR UPDATE OF s`, [brandId, channel])
  let cancelled = 0, unresolved = 0
  for (const row of rows.rows) {
    const unknown = !!row.attempt_id && (!row.result_status || (row.result_status === "unknownOutcome" && !["publicationFound", "confirmedAbsent", "publicationFailed"].includes(row.reconciliation_status ?? "")))
    if (unknown) { unresolved++; continue }
    await c.query(`INSERT INTO social_content_schedule_events(id,schedule_id,revision,event_type,publish_at,actor_user_id,occurred_at,reason)
      VALUES($1,$2,$3,'cancelled',NULL,$4,now(),$5)`, [randomUUID(), row.id, row.revision + 1, ownerId, "არხი ოპერაციულად გამორთულია."])
    cancelled++
  }
  return { cancelled, unresolved }
}
export async function requireNoteBrand(db: Pool | PoolClient, ownerId: string, brandId: string) {
  const r = await db.query("SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=$1 AND w.owner_user_id=$2", [brandId, ownerId])
  if (!r.rowCount) throw Error("ბრენდი ვერ მოიძებნა.")
}
export async function listNotes(pool: Pool, ownerId: string, context: NoteContext): Promise<NoteEntry[]> {
  await requireNoteBrand(pool, ownerId, context.brandId)
  const rows = await pool.query<Row>(`SELECT n.* FROM contextual_notes n WHERE ${owned} AND n.brand_id=$2 AND n.context->>'section'=$3 AND (n.context->>'week'=$4 OR $3 NOT IN ('week','content')) ORDER BY n.created_at DESC LIMIT 40`, [ownerId, context.brandId, context.section, context.week])
  return rows.rows.map(publicNote)
}
export async function reserveVoiceRequest(pool: Pool, ownerId: string) {
  await transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`contextual-voice:${ownerId}`])
    const count = await c.query<{ n: number }>("SELECT count(*)::int n FROM contextual_voice_requests WHERE owner_user_id=$1 AND created_at>now()-interval '1 hour'", [ownerId])
    if (count.rows[0]!.n >= 30) throw Error("ამ საათში ხმის შეყვანის ლიმიტი ამოიწურა. შეგიძლიათ ტექსტი დაწეროთ.")
    await c.query("INSERT INTO contextual_voice_requests(owner_user_id) VALUES($1)", [ownerId])
  })
}

type CanonicalTarget = { version: string; label: string; data: Record<string, unknown> }
function resolveCanonicalTarget(context: NoteContext, planning: PlanningView, dossier: BrandDossier | null): CanonicalTarget {
  const target = context.target
  if (!target) throw Error("არჩეული ობიექტი ვერ მოიძებნა.")
  if (target.type === "post") {
    const post = context.postKey ? planning.posts?.payload.outline?.posts[weeklyPostIndex(context.postKey)] : null
    if (!post || !context.postKey || !context.channel || !planning.posts || target.id !== `${context.postKey}:${context.channel}` || !post.channels.some(item => item.channel === context.channel)) throw Error("არჩეული პოსტი შეიცვალა. განაახლეთ გვერდი და ხელახლა აირჩიეთ.")
    return { version: planning.posts.updatedAt, label: post.title, data: { postKey: context.postKey, channel: context.channel, title: post.title } }
  }
  if (["weekly_objective", "audience_focus", "content_direction", "progress_signal"].includes(target.type)) {
    const run = planning.run, plan = run?.payload.plan
    if (!run || !plan) throw Error("არჩეული გეგმის ნაწილი აღარ არსებობს. განაახლეთ გვერდი.")
    if (target.type === "weekly_objective" && target.id === "objective") return { version: run.updatedAt, label: "კვირის მთავარი ამოცანა", data: { objective: plan.objective.objective, rationale: plan.objective.rationale } }
    if (target.type === "audience_focus") {
      const primary = plan.audienceFocus.primary
      if (target.id !== `${primary.source}:${primary.id}`) throw Error("არჩეული აუდიტორიული ფოკუსი შეიცვალა. განაახლეთ გვერდი.")
      const audience = run.payload.basis.payload.landscape?.entries.find(entry => entry.source === primary.source && entry.audience.id === primary.id)?.audience
      return { version: run.updatedAt, label: "კვირის აუდიტორიული ფოკუსი", data: { primary, name: audience?.name ?? null, rationale: plan.audienceFocus.rationale } }
    }
    if (target.type === "content_direction") {
      const direction = plan.contentDirections.find(item => item.id === target.id)
      if (!direction) throw Error("არჩეული კონტენტის მიმართულება შეიცვალა. განაახლეთ გვერდი.")
      return { version: run.updatedAt, label: `კონტენტის მიმართულება: ${direction.direction}`, data: { direction: direction.direction, purpose: direction.purpose, rationale: direction.rationale, order: direction.order } }
    }
    const index = Number(target.id.match(/^signal-(\d+)$/u)?.[1]) - 1
    const signal = run.payload.review?.progressSignals[index]
    if (!signal || index < 0) throw Error("არჩეული პროგრესის ნიშანი შეიცვალა. განაახლეთ გვერდი.")
    return { version: run.updatedAt, label: `პროგრესის ნიშანი ${index + 1}`, data: { signal } }
  }
  const payload = dossier?.payload, understanding = payload?.understanding
  if (!dossier || !payload || !understanding) throw Error("არჩეული ბრენდის ნაწილი აღარ არსებობს. განაახლეთ გვერდი.")
  const version = `${dossier.sessionId}:${dossier.revision}`
  if (target.type === "business_summary" && target.id === "business-summary") return { version, label: "ბიზნესის მოკლე აღწერა", data: { summary: understanding.summary } }
  if (target.type === "positioning" && target.id === "positioning") return { version, label: "პოზიციონირება", data: { positioning: understanding.positioning } }
  if (target.type === "audience_hypothesis") {
    const hypothesis = payload.hypotheses.find(item => item.id === target.id)
    if (hypothesis) return { version, label: `აუდიტორია: ${hypothesis.name}`, data: { hypothesis } }
  }
  if (target.type === "offer") {
    const index = Number(target.id.match(/^offer-(\d+)$/u)?.[1]) - 1
    const offer = understanding.offers[index]
    if (offer && index >= 0) return { version, label: `შეთავაზება: ${offer.name}`, data: { name: offer.name, description: offer.description } }
  }
  if (target.type === "communication_rule") {
    const index = Number(target.id.match(/^framing-(\d+)$/u)?.[1]) - 1
    const rule = payload.envelope?.framingRules[index]
    if (rule && index >= 0) return { version, label: `საკომუნიკაციო წესი ${index + 1}`, data: { rule, kind: "framing" } }
  }
  throw Error("არჩეული ობიექტი შეიცვალა. განაახლეთ გვერდი და მიმდინარე ვერსია ხელახლა აირჩიეთ.")
}

// The interpreter needs the displayed decisions and their rationale. A planning
// payload also contains past weeks, private instructions and nested dossiers.
function notePlan({ run, stale }: PlanningView) {
  const plan = run?.payload.plan
  if (!run || !plan) return null
  const audience = (ref: typeof plan.audienceFocus.primary) =>
    run.payload.basis.payload.landscape?.entries.find(e => e.source === ref.source && e.audience.id === ref.id)?.audience.name ?? null
  const { primary, secondary, rationale } = plan.audienceFocus
  return {
    week: run.week, status: run.status, stale, objective: plan.objective,
    focus: { primary: audience(primary), secondary: secondary.map(audience), rationale },
    directions: plan.contentDirections.map(({ direction, purpose, rationale }) => ({ direction, purpose, rationale })),
    experiment: plan.experimentDecision.experiment?.hypothesis ?? null,
    progressSignals: run.payload.review?.progressSignals ?? [],
  }
}

function noteStrategy(active: SocialStrategy | null, selected: NoteContext["channel"]) {
  if (active?.status !== "approved" || !active.payload.proposal) return null
  const { objective, rationale, horizon, plan, channels } = active.payload.proposal
  return {
    objective, rationale, horizon, audienceChange: plan.audienceChange, mustNotClaim: plan.mustNotClaim,
    channels: channels.filter(c => !selected || c.channel === selected)
      .map(({ channel, action, role, reason }) => ({ channel, action, role, reason })),
  }
}

export async function submitNote(pool: Pool, ownerId: string, input: { id: string; text: string; source: NoteEntry["source"]; context: NoteContext }, injectedReasoner?: BrandReasoner): Promise<NoteEntry> {
  const reserved = await transaction(pool, async c => {
    await requireNoteBrand(c, ownerId, input.context.brandId)
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`contextual-note:${ownerId}`])
    const existing = (await c.query<Row>(`SELECT n.* FROM contextual_notes n WHERE ${owned} AND n.id=$2 FOR UPDATE`, [ownerId, input.id])).rows[0]
    if (existing) {
      if (existing.raw_text !== input.text || hash(requestContextIdentity(existing.context)) !== hash(requestContextIdentity(input.context))) throw Error("ეს შენიშვნა უკვე სხვა ტექსტით შეინახა. გაგზავნეთ ახალი შენიშვნა.")
      return { existing }
    }
    const count = await c.query<{ n: number }>("SELECT count(*)::int n FROM contextual_notes WHERE owner_user_id=$1 AND created_at>now()-interval '1 hour'", [ownerId])
    if (count.rows[0]!.n >= 40) throw Error("ამ საათში შენიშვნების ლიმიტი ამოიწურა. მოგვიანებით სცადეთ.")
    await c.query("INSERT INTO contextual_notes(id,owner_user_id,brand_id,context,raw_text,input_source,status) VALUES($1,$2,$3,$4::jsonb,$5,$6,'processing')", [input.id, ownerId, input.context.brandId, JSON.stringify(input.context), input.text, input.source])
    return { existing: null }
  })
  if (reserved.existing) return publicNote(reserved.existing)
  try {
    let context = input.context
    const [planning, dossier, strategy, history, screenData, activeRules] = await Promise.all([
      readPlanningView(pool, ownerId, context.brandId, context.week), readBrandDossier(pool, ownerId, context.brandId), readStrategyView(pool, ownerId, context.brandId), listNotes(pool, ownerId, context),
      context.section === "results" ? Promise.all([new PostgresSocialAnalyticsStore(pool).listResults({ ownerId, brandId: context.brandId }), readWeekEvidence(pool, ownerId, context.brandId)]).then(([analytics, evidence]) => ({ analytics, evidence })) : context.section === "connections" || context.section === "overview" ? readConnectionAccounts(new PostgresSocialConnectionsStore(pool), { ownerId, brandId: context.brandId }) : Promise.resolve(null),
      listOperatingRules(pool, ownerId, context.brandId),
    ])
    if (context.runId && context.runId !== planning.run?.id) throw Error("არჩეული პოსტი ძველ გეგმას ეკუთვნის. განაახლეთ გვერდი და ხელახლა აირჩიეთ.")
    if (context.postVersion && context.postVersion !== planning.posts?.updatedAt) throw Error("არჩეული პოსტი შეიცვალა. ხელახლა აირჩიეთ პოსტი და შენიშვნა მიმდინარე ტექსტს მიამაგრეთ.")
    const post = context.postKey ? planning.posts?.payload.outline?.posts[weeklyPostIndex(context.postKey)] : null
    const copy = context.postKey ? planning.posts?.payload.copies[context.postKey] : null
    if (context.postKey && (!post || !copy || !context.channel || !post.channels.some(c => c.channel === context.channel))) throw Error("არჩეული პოსტის ტექსტი ჯერ არ არის მზად ან შეიცვალა.")
    if (context.target) {
      const canonical = resolveCanonicalTarget(context, planning, dossier)
      const canonicalHash = targetHash(canonical.data)
      if (context.target.version !== canonical.version || context.target.hash !== canonicalHash || hash(context.target.data) !== hash(canonical.data)) throw Error("არჩეული ობიექტი შეიცვალა. განაახლეთ გვერდი და მიმდინარე ვერსია ხელახლა აირჩიეთ.")
      context = { ...context, target: { ...context.target, version: canonical.version, label: canonical.label, hash: canonicalHash, data: canonical.data } }
      await pool.query("UPDATE contextual_notes SET context=$2::jsonb,updated_at=now() WHERE id=$1 AND status='processing'", [input.id, JSON.stringify(context)])
    }
    // Only the confirmed dossier is reusable. A note has no channel study grant.
    // Keep the same filtered brand projection for uncached jobs and retries.
    const source = dossier ? { basis: dossier, active: [] } : undefined
    const teamContext = source && !injectedReasoner && !freeGrant() && process.env.UNDA_TEAM_CACHE !== "off"
      ? await contextLoader(pool, ownerId, context.brandId, source)() : undefined
    const cached = teamContext?.parts.find(p => p.slot === "brand")
    const brandKnowledge = cached ? JSON.parse(cached.content)
      : source ? contextDocuments(source).find(doc => doc.kind === "brand")?.data ?? null : null
    const reason = injectedReasoner ?? createBrandReasoner(async run => {
      await pool.query("INSERT INTO contextual_note_model_runs(id,note_id,payload) VALUES($1,$2,$3::jsonb)", [run.id, input.id, JSON.stringify(run)])
    }, { teamContext, requestTimeoutMs: 40_000, ...(process.env.OPENAI_CONTEXTUAL_NOTES_MODEL ? { model: process.env.OPENAI_CONTEXTUAL_NOTES_MODEL } : {}) })
    const interpretation = await reason<Interpretation>({ step: "contextual_notes", version: "contextual-notes-v1", prompt: INTERPRETER_PROMPT, schema: INTERPRETATION_SCHEMA,
      input: { message: input.text, context, screenData, selectedTarget: context.target ?? null,
        selectedPost: post ? { post, copy, channel: context.channel } : null,
        plan: notePlan(planning), brandKnowledge, strategy: noteStrategy(strategy.active, context.channel),
        recentConversation: history.filter(n => n.id !== input.id && n.context.postKey === context.postKey && n.context.channel === context.channel).slice(0, 6).reverse().map(n => ({ text: n.text, response: n.message, status: n.status })) },
      validate: v => (v as Interpretation).statements.some(s => !input.text.includes(s.quote)) ? ["Every quote must be an exact excerpt of the current user message, not history."] : [],
    })
    let decision = decideNote(interpretation, context)
    if (decision.action === "revise_plan" && (!planning.run || planning.stale || !["ready", "approved"].includes(planning.run.status) || context.week !== currentWeek())) decision = { mode: "clarify", action: "none", message: "გეგმა ჯერ მზადდება, მოძველებულია ან სხვა კვირას ეკუთვნის. მიმდინარე გეგმის დასრულების შემდეგ გავაგრძელოთ; შენიშვნა შენახულია." }
    if (decision.action === "revise_brand" && !dossier) decision = { mode: "clarify", action: "none", message: "ჯერ ბრენდის გაცნობა დაასრულეთ, შემდეგ მის ინფორმაციას დავაზუსტებთ." }
    let snapshot: Snapshot | null = null
    if (decision.action === "revise_plan" && planning.run) snapshot = { plan: { runId: planning.run.id, version: planning.run.version, status: planning.run.status, updatedAt: planning.run.updatedAt, priority: planning.run.payload.priority, payloadHash: hash(planning.run.payload) } }
    if (decision.action === "revise_brand" && dossier) snapshot = { brand: { sessionId: dossier.sessionId, revision: dossier.revision, inputNotesHash: hash(dossier.payload.input.notes) } }
    if (decision.action === "set_operating_rule") {
      const rule = interpretOperatingRule(interpretation)
      if (!rule) decision = { mode: "clarify", action: "none", message: "მუდმივი წესის ზუსტი ფორმა ან მოქმედების არე ვერ განვსაზღვრეთ. გთხოვთ, ერთი წინადადებით მიუთითოთ წესი და არხი." }
      else snapshot = { rule }
    }
    if (decision.action === "set_channel_policy") {
      const change = interpretChannelPolicy(interpretation)
      if (!change) decision = { mode: "explain", action: "none", message: "ანგარიშის კავშირის წაშლა ცალკე მოქმედებაა და ამ შენიშვნიდან არ სრულდება." }
      else {
        const [impact, policies] = await Promise.all([channelImpact(pool, context.brandId, change.channel), listChannelPolicies(pool, ownerId, context.brandId)])
        const previousActive = policies.find(policy => policy.channel === change.channel)?.active ?? true
        snapshot = { channelPolicy: { ...change, previousActive, ...impact } }
        decision = { ...decision, message: `${decision.message}\nმომავალ განრიგში ${impact.affectedFuture} ჩანაწერია: დადასტურების შემდეგ ${impact.affectedFuture - impact.unresolved} უსაფრთხოდ გაუქმდება${impact.unresolved ? `; ${impact.unresolved} უკვე გაგზავნილი და ჯერ გაურკვეველი შედეგის გამო ავტომატურად გაუქმებულად არ ჩაითვლება` : ""}.` }
      }
    }
    if (decision.action === "revise_post") {
      if (!planning.run || planning.stale || planning.posts?.status !== "ready" || planning.posts.approvedAt || planning.run.status !== "ready" || context.week !== currentWeek()) decision = { mode: "explain", action: "none", message: "პირდაპირი შესწორება მხოლოდ მიმდინარე, ჯერ დაუდასტურებელი პოსტისთვის არის შესაძლებელი. დადასტურებული კონტენტისთვის კვირის გეგმის ახალი ვერსია მოამზადეთ. შენიშვნა შენახულია." }
      else {
        const postRules = applicablePostOperatingRules(activeRules, post!.channels)
        const revised = await reason<PostCopy>({ step: "contextual_post_revision", version: "contextual-post-v1", schema: POST_COPY_SCHEMA,
          prompt: "Revise ONLY the selected channel of this draft according to the current user instruction. Preserve the post's objective, factual boundaries, format and every unselected channel exactly. Obey every context.operatingRules entry only in its exact scope and communication element; address_form requires semantic Georgian phrasing judgment. Do not invent facts. Do not store a brand preference. Return full copy including unchanged variants.",
          input: { instruction: interpretation.instruction, channel: context.channel, current: copy, brandKnowledge,
            context: { ...postJob(planning.run, post!), operatingRules: postRules.map(rule => ({ kind: rule.kind, effect: rule.effect, parameter: rule.parameter, directive: rule.directive, scope: rule.scope, enforcement: operatingRuleEnforcement(rule) })) } },
          validate: v => [...validatePostCopy(v as PostCopy, post!), ...(v as PostCopy).variants.filter(variant => variant.channel === context.channel).flatMap(variant => validateVariantOperatingRules(variant, activeRules)), ...((v as PostCopy).variants.filter(p => p.channel !== context.channel).some(p => hash(p) !== hash(copy!.variants.find(old => old.channel === p.channel))) ? ["Unselected channel must remain byte-for-byte unchanged"] : [])],
        })
        snapshot = { post: { runId: planning.run.id, postKey: context.postKey!, channel: context.channel!, batchUpdatedAt: planning.posts!.updatedAt, before: copy!, after: revised } }
      }
    }
    // Save the proposal before execution. Both application and ledger completion share a transaction.
    const status = decision.mode === "clarify" ? "clarification" : decision.mode === "explain" ? "answered" : "proposed"
    const saved = await pool.query("UPDATE contextual_notes SET interpretation=$2::jsonb,decision=$3::jsonb,snapshot=$4::jsonb,status=$5,message=$6,updated_at=now() WHERE id=$1 AND status='processing' AND created_at>now()-interval '5 minutes'", [input.id, JSON.stringify(interpretation), JSON.stringify(decision), snapshot ? JSON.stringify(snapshot) : null, status, decision.message])
    if (!saved.rowCount) throw Error("დამუშავების დრო ამოიწურა. ცვლილება არ შესრულდა; ხელახლა სცადეთ.")
    if (decision.mode === "apply") return applyNote(pool, ownerId, input.id, false)
  } catch (error) {
    const message = error instanceof Error && /[ა-ჰ]/u.test(error.message) ? error.message : "შენიშვნა შენახულია, მაგრამ დამუშავება ვერ დასრულდა. სცადეთ ხელახლა."
    await pool.query("UPDATE contextual_notes SET status='failed',message=$2,updated_at=now() WHERE id=$1 AND status IN ('processing','proposed')", [input.id, message])
  }
  return publicNote((await pool.query<Row>(`SELECT n.* FROM contextual_notes n WHERE ${owned} AND n.id=$2`, [ownerId, input.id])).rows[0]!)
}

async function lockNote(c: PoolClient, ownerId: string, id: string) {
  const note = (await c.query<Row>(`SELECT n.* FROM contextual_notes n WHERE ${owned} AND n.id=$2 FOR UPDATE OF n`, [ownerId, id])).rows[0]
  if (!note) throw Error("შენიშვნა ვერ მოიძებნა.")
  if (!await hasSubscription(c, ownerId)) throw Error("გასაგრძელებლად განაახლეთ გამოწერა.")
  return note
}
async function lockCurrentPost(c: PoolClient, note: Row) {
  const runId = note.snapshot!.post?.runId ?? note.snapshot!.run!.id
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`brand-confirm:${note.brand_id}`])
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`weekly-plan:${note.brand_id}:${note.context.week}`])
  const rows = await c.query<{ payload: PostsPayload; status: string; approved_at: Date | null; basis_session_id: string; basis_revision: string }>(`SELECT p.payload,p.status,p.approved_at,r.payload#>>'{basis,sessionId}' basis_session_id,r.payload#>>'{basis,revision}' basis_revision FROM weekly_post_batches p JOIN weekly_planning_runs r ON r.id=p.run_id
    WHERE r.id=$1 AND r.owner_user_id=$2 AND r.brand_id=$3 AND r.status='ready'
    AND r.week_start=date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date
    AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version AND n.status NOT IN ('superseded','changesRequested'))
    AND EXISTS(SELECT 1 FROM social_strategies s WHERE s.id::text=r.payload#>>'{socialStrategy,id}' AND s.status='approved')
    AND NOT EXISTS(SELECT 1 FROM social_publication_inputs i WHERE i.source_weekly_run_id=r.id)
    FOR UPDATE OF r,p`, [runId, note.owner_user_id, note.brand_id])
  const row = rows.rows[0]
  if (!row || row.approved_at || !["ready", "queued"].includes(row.status)) throw Error("პოსტი შეიცვალა, დასტურდება ან მუშავდება. განაახლეთ გვერდი და სცადეთ ხელახლა.")
  const currentBasis = (await c.query<{ session_id: string; revision: number }>("SELECT session_id,revision FROM brand_dossiers WHERE brand_id=$1 ORDER BY id DESC LIMIT 1", [note.brand_id])).rows[0]
  if (currentBasis?.session_id !== row.basis_session_id || currentBasis.revision !== Number(row.basis_revision)) throw Error("ბრენდის ინფორმაცია შეიცვალა. ჯერ განაახლეთ კვირის გეგმა.")
  return row
}
async function writePostRevision(c: PoolClient, note: Row, payload: PostsPayload, copy: PostCopy, kind: string) {
  const postKey = note.context.postKey!
  payload.copies[postKey] = copy
  payload.operatingRules = await listOperatingRules(c, note.owner_user_id, note.brand_id)
  // Reuse the existing quality review worker; edited content cannot inherit approval.
  payload.review = null
  const runId = note.snapshot!.post?.runId ?? note.snapshot!.run!.id
  await c.query("UPDATE weekly_post_batches SET payload=$2::jsonb,status='queued',step='review',lease_token=NULL,lease_until=NULL,error=NULL,updated_at=now() WHERE run_id=$1", [runId, JSON.stringify(payload)])
  await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,$2,$3::jsonb)", [runId, kind, JSON.stringify({ noteId: note.id, postKey, channel: note.context.channel, ownerId: note.owner_user_id })])
}
export async function applyNote(pool: Pool, ownerId: string, id: string, confirmed: boolean): Promise<NoteEntry> {
  return transaction(pool, async c => {
    const n = await lockNote(c, ownerId, id)
    if (n.status === "applied") return publicNote(n)
    if (n.status !== "proposed" || !n.decision || !n.snapshot || !n.interpretation) throw Error("ამ შენიშვნას დასადასტურებელი ცვლილება არ აქვს.")
    if (n.decision.mode === "confirm" && !confirmed) throw Error("ჯერ გადაამოწმეთ და დაადასტურეთ ცვლილების შედეგი.")
    if (!["confirm", "apply"].includes(n.decision.mode)) throw Error("ცვლილება არ არის დაშვებული.")
    const snapshot = n.snapshot
    let result: Result
    let message: string
    if (n.decision.action === "revise_plan") {
      const previous = snapshot.plan ?? (snapshot.run ? { runId: snapshot.run.id, version: snapshot.run.version, priority: snapshot.run.payload.priority } : null)
      if (!previous) throw Error("გეგმის საწყისი ვერსია ვერ მოიძებნა.")
      const next = await beginWeeklyPlanning(pool, ownerId, { id: randomUUID(), brandId: n.brand_id, week: n.context.week, priority: previous.priority, parentId: previous.runId, parentVersion: previous.version, revisionNote: `${n.interpretation.instruction}\nშეინარჩუნე ამ კვირის ბიზნესმიზანი; შეზღუდვის შესაბამისად თავიდან შეაფასე მის მისაღწევად გამოსადეგი მოქმედებები.` }, c)
      result = { targetId: next.id, previousId: previous.runId, targetUrl: `/workspace/week?week=${n.context.week}`, canUndo: true }
      message = "კვირის გეგმის ახალი ვერსიის მომზადება დაიწყო. წინა ვერსია ისტორიაშია; სანამ ახალ ვერსიაზე კონტენტი ან სხვა შემდგომი სამუშაო არ შექმნილა, ცვლილების დაბრუნება შეგიძლიათ."
    } else if (n.decision.action === "revise_brand") {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`brand-confirm:${n.brand_id}`])
      const latest = (await c.query<{ session_id: string; revision: number; payload: BrandDossier["payload"] }>("SELECT session_id,revision,payload FROM brand_dossiers WHERE brand_id=$1 ORDER BY id DESC LIMIT 1", [n.brand_id])).rows[0]
      const source = snapshot.brand ?? (snapshot.dossier ? { sessionId: snapshot.dossier.sessionId, revision: snapshot.dossier.revision, inputNotesHash: hash(snapshot.dossier.payload.input.notes) } : null)
      if (!source || latest?.session_id !== source.sessionId || latest?.revision !== source.revision || hash(latest.payload.input.notes) !== source.inputNotesHash) throw Error("ბრენდი შეიცვალა. ახალი შენიშვნით გადაამოწმეთ ცვლილება.")
      const nextId = randomUUID()
      const old = latest.payload.input
      const notes = `${old.notes}\n\nბრენდის ფაქტობრივი დაზუსტება:\n${n.interpretation.instruction}`
      if (notes.length > 8000) throw Error("ბრენდის აღწერა უკვე გრძელია. დაზუსტება ბრენდის გვერდზე შეიტანეთ.")
      const draft = await saveDiscoveryDraft(pool, ownerId, nextId, { ...old, notes }, n.brand_id, c)
      if (draft.id !== nextId) throw Error("ბრენდის სხვა დაზუსტება უკვე გახსნილია. ჯერ ის დაასრულეთ ბრენდის გვერდზე.")
      result = { targetId: draft.id, targetUrl: `/onboarding?brand=${encodeURIComponent(n.brand_id)}`, canUndo: true }
      message = "ბრენდის დაზუსტების მონახაზი მომზადებულია. ბრენდის გვერდზე გაუშვით ანალიზი და გადაამოწმეთ შედეგი. მოქმედი ინფორმაცია ჯერ არ შეცვლილა."
    } else if (n.decision.action === "revise_post") {
      const row = await lockCurrentPost(c, n)
      const before = snapshot.post?.before ?? snapshot.postCopy
      const after = snapshot.post?.after ?? snapshot.revisedCopy
      if (row.status !== "ready" || hash(row.payload.copies[n.context.postKey!]) !== hash(before)) throw Error("არჩეული ტექსტი შეიცვალა. ხელახლა გაგზავნეთ შენიშვნა მიმდინარე ვერსიისთვის.")
      if (!after || !before) throw Error("შესწორებული ტექსტი ვერ მოიძებნა.")
      await writePostRevision(c, n, row.payload, after, "contextual-post-revised")
      result = { targetId: snapshot.post?.runId ?? snapshot.run!.id, targetUrl: `/workspace/content?week=${n.context.week}#post-${Number(n.context.postKey!.slice(1))}`, canUndo: true, before, after }
      message = "არჩეული პოსტის ტექსტი შევასწორე. ტექსტი ხარისხის შემოწმებას გაივლის; გამოქვეყნებისთვის კვლავ დადასტურებაა საჭირო. წინა ტექსტის დაბრუნება შეგიძლიათ."
    } else if (n.decision.action === "set_operating_rule") {
      if (!snapshot.rule) throw Error("მუდმივი წესის აღწერა ვერ მოიძებნა.")
      const activated = await activateOperatingRule(c, { ownerId, brandId: n.brand_id, noteId: n.id, rule: snapshot.rule })
      result = { targetId: activated.rule.id, ruleId: activated.rule.id, targetUrl: n.context.section === "settings" ? "/workspace/settings" : `/workspace/${n.context.section}`, canUndo: activated.created }
      message = activated.created ? `მოქმედი წესი შენახულია: ${activated.rule.directive} მომავალ შესაბამის კონტენტში ეს წესი ავტომატურად შევა. ${activated.superseded.length ? "გადაფარული წინა წესი ისტორიაში დარჩა." : ""}` : "იგივე წესი უკვე მოქმედია; ახალი დუბლიკატი არ შექმნილა."
    } else if (n.decision.action === "set_channel_policy") {
      const change = snapshot.channelPolicy
      if (!change) throw Error("არხის გადაწყვეტილება ვერ მოიძებნა.")
      const policy = await setChannelPolicy(c, { ownerId, brandId: n.brand_id, noteId: n.id, channel: change.channel, active: change.active })
      const stopped = change.active ? { cancelled: 0, unresolved: 0 } : await cancelSafeFutureSchedules(c, ownerId, n.brand_id, change.channel)
      let planId: string | undefined, previousId: string | undefined
      const current = await readPlanningView(pool, ownerId, n.brand_id, n.context.week)
      if (current.run && n.context.week === currentWeek() && ["ready", "approved", "failed"].includes(current.run.status)) {
        previousId = current.run.id
        const next = await beginWeeklyPlanning(pool, ownerId, { id: randomUUID(), brandId: n.brand_id, week: n.context.week, priority: current.run.payload.priority, parentId: current.run.id, parentVersion: current.run.version, revisionNote: `${change.channel} არხის ოპერაციული სტატუსი შეიცვალა. შეინარჩუნე ბიზნესმიზანი და თავიდან შეაფასე არხების ნაზავი; სხვა არხზე კონტენტი მექანიკურად არ გადაიტანო.` }, c)
        planId = next.id
      }
      result = { targetId: planId ?? policy.eventId ?? n.id, ...(previousId ? { previousId } : {}), targetUrl: `/workspace/week?week=${n.context.week}`, canUndo: !!policy.eventId, policyEventId: policy.eventId, policyRevision: policy.revision, cancelledSchedules: stopped.cancelled, unresolvedSchedules: stopped.unresolved }
      message = `${SOCIAL_CHANNEL_NAMES[change.channel]} ${change.active ? "კვლავ აქტიური სამუშაო არხია" : "აღარ არის აქტიური სამუშაო არხი"}. კავშირი, ისტორია და ანალიტიკა შენარჩუნდა.${stopped.cancelled ? ` ${stopped.cancelled} მომავალი განრიგი გაუქმდა და ისტორიაში დარჩა.` : ""}${stopped.unresolved ? ` ${stopped.unresolved} გაგზავნის გაურკვეველი შედეგი გასარკვევად დარჩა.` : ""}${planId ? " მიმდინარე კვირის გეგმის ახალი კანდიდატი მზადდება." : ""}`
    } else throw Error("ამ ცვლილების შესრულება ჯერ არ არის მხარდაჭერილი.")
    const row = (await c.query<Row>("UPDATE contextual_notes SET status='applied',message=$2,result=$3::jsonb,confirmed_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$1 RETURNING *", [id, message, JSON.stringify(result), confirmed])).rows[0]!
    return publicNote(row)
  })
}
export async function resolveNote(pool: Pool, ownerId: string, id: string, action: "dismiss" | "undo"): Promise<NoteEntry> {
  return transaction(pool, async c => {
    const n = await lockNote(c, ownerId, id)
    if (action === "dismiss") {
      if (n.status === "dismissed") return publicNote(n)
      if (n.status !== "proposed") throw Error("ამ შენიშვნას დასადასტურებელი ცვლილება არ აქვს.")
      return publicNote((await c.query<Row>("UPDATE contextual_notes SET status='dismissed',message='ცვლილება არ შესრულდა.',updated_at=now() WHERE id=$1 RETURNING *", [id])).rows[0]!)
    }
    if (n.status === "reverted") return publicNote(n)
    if (n.status !== "applied" || !n.result?.canUndo) throw Error("ამ ცვლილების პირდაპირ დაბრუნება შეუძლებელია.")
    if (n.decision?.action === "revise_post") {
      const current = await lockCurrentPost(c, n)
      if (hash(current.payload.copies[n.context.postKey!]) !== hash(n.result.after)) throw Error("ტექსტი მოგვიანებით შეიცვალა. დაბრუნება ამ ახალ ცვლილებას გადაფარავდა; გამოიყენეთ ახალი შენიშვნა.")
      await writePostRevision(c, n, current.payload, n.result.before!, "contextual-post-reverted")
    } else if (n.decision?.action === "revise_brand") {
      // Only the draft created by this operation may be removed.
      const deleted = await c.query("DELETE FROM brand_discovery_sessions WHERE id=$1 AND owner_user_id=$2 AND brand_id=$3 AND status='draft'", [n.result.targetId, ownerId, n.brand_id])
      if (!deleted.rowCount) throw Error("ბრენდის მონახაზი უკვე მუშავდება ან შეიცვალა. მოქმედი ცოდნა ამ დაბრუნებით არ შეიცვლება.")
    } else if (n.decision?.action === "revise_plan") {
      if (!n.result.previousId) throw Error("წინა გეგმის ვერსია ვერ მოიძებნა.")
      await revertContextualPlanningRevision(c, ownerId, n.brand_id, n.context.week, n.result.targetId, n.result.previousId)
    } else if (n.decision?.action === "set_operating_rule") {
      await revertOperatingRule(c, ownerId, n.brand_id, n.result.ruleId ?? n.result.targetId)
    } else if (n.decision?.action === "set_channel_policy") {
      if (!n.result.policyEventId || !n.result.policyRevision) throw Error("არხის ცვლილება უკვე მოქმედ მდგომარეობას ემთხვეოდა და დასაბრუნებელი ჩანაწერი არ აქვს.")
      if (n.result.previousId && n.result.targetId !== n.result.policyEventId) await revertContextualPlanningRevision(c, ownerId, n.brand_id, n.context.week, n.result.targetId, n.result.previousId)
      await revertChannelPolicy(c, { ownerId, brandId: n.brand_id, noteId: n.id, eventId: n.result.policyEventId, expectedRevision: n.result.policyRevision })
    } else throw Error("პირდაპირი დაბრუნება ამ ცვლილებისთვის არ არის ხელმისაწვდომი.")
    const suffix = n.decision?.action === "set_channel_policy" && (n.result.cancelledSchedules ?? 0) > 0 ? " გაუქმებული განრიგები ავტომატურად არ აღდგენილა; მათი ისტორია შენარჩუნებულია." : ""
    return publicNote((await c.query<Row>("UPDATE contextual_notes SET status='reverted',message=$2,reverted_at=now(),updated_at=now() WHERE id=$1 RETURNING *", [id, `ცვლილება დაბრუნებულია. ჩანაწერი ისტორიაში შენარჩუნდა.${suffix}`])).rows[0]!)
  })
}
