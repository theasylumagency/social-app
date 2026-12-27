import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import { scheduledVisualHold, type VisualReviewSnapshot } from "../../application/publishing/visual-review"
import { needsClientOriginal, type VisualBrand } from "../../blueprints/social/weekly-planning/visual-source"
import type { PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { preparationView } from "../../application/weekly-planning/preparation"
import { listPostAssets } from "./weekly-posts-store"
import { createHash } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type {
  SocialContentPublishAttempt, SocialContentPublishAttemptId, SocialContentPublishResultId, SocialContentSchedule,
  SocialContentScheduleEvent, SocialContentScheduleLifecycleState, SocialPublishingAccount,
} from "../../blueprints/social"
import { createInitialSocialContentScheduleLifecycleState, rescheduleSocialContent, cancelSocialContentSchedule } from "../../blueprints/social/content-schedule-lifecycle"
import type { IsoDateTime } from "../../core/domain/primitives"
import { publicationCalendarHold, selectedCommunityEvents, type CalendarPublication } from "../../application/publishing/calendar-review"
import { decodeSocialPublicationBundle } from "../../application/publishing/publication-bundle-codec"
import type { DueSocialPublication, PersistedSocialSchedule, SocialPublicationStore } from "../../application/publishing/publication-store"
import type { PublicationAssetSource, PublishableAsset } from "../../application/publishing/delivery-store"

type ScheduleRow = {
  id: string; brand_id: string; publication_input_id: string; publishing_account_id: string; content_id: string;
  draft_id: string; draft_version: number; content_execution_spec_id: string; channel: "facebook" | "instagram" | "linkedin";
  authorization: SocialContentSchedule["authorization"]; publish_at: Date; scheduled_at: Date; post_key?: string;
}
type EventRow = { id: string; schedule_id: string; revision: number; event_type: "rescheduled" | "cancelled"; publish_at: Date | null;
  actor_user_id: string; occurred_at: Date; reason: string | null }

const stable = (kind: string, values: readonly (string | number)[]) => `social:${kind}:${createHash("sha256").update(values.join("\u0000")).digest("hex")}`
const scheduleFrom = (row: ScheduleRow): SocialContentSchedule => ({ id: row.id, contentId: row.content_id, draftId: row.draft_id,
  draftVersion: row.draft_version, contentExecutionSpecId: row.content_execution_spec_id, channel: row.channel,
  authorization: row.authorization, publishAt: row.publish_at.toISOString(), scheduledAt: row.scheduled_at.toISOString() }) as SocialContentSchedule

function lifecycle(schedule: SocialContentSchedule, rows: readonly EventRow[]): SocialContentScheduleLifecycleState {
  let state = createInitialSocialContentScheduleLifecycleState(schedule)
  for (const row of rows) {
    if (row.event_type === "rescheduled") state = rescheduleSocialContent({ id: row.id as never, schedule, currentState: state,
      publishAt: row.publish_at!.toISOString() as IsoDateTime, changedBy: row.actor_user_id as never,
      changedAt: row.occurred_at.toISOString() as IsoDateTime }).state
    else state = cancelSocialContentSchedule({ id: row.id as never, schedule, currentState: state,
      ...(row.reason ? { reason: row.reason } : {}), changedBy: row.actor_user_id as never,
      changedAt: row.occurred_at.toISOString() as IsoDateTime }).state
  }
  return state
}

async function assertBrand(client: PoolClient, ownerId: string, brandId: string) {
  const row = await client.query(`SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id
    WHERE b.id=$1 AND w.owner_user_id=$2 FOR UPDATE OF b`, [brandId, ownerId])
  if (!row.rowCount) throw new Error("Brand access denied")
}

async function eventsFor(client: Pool | PoolClient, ids: readonly string[]) {
  if (!ids.length) return new Map<string, EventRow[]>()
  const rows = await client.query<EventRow>("SELECT * FROM social_content_schedule_events WHERE schedule_id=ANY($1::text[]) ORDER BY schedule_id,revision", [ids])
  const map = new Map<string, EventRow[]>()
  for (const row of rows.rows) map.set(row.schedule_id, [...(map.get(row.schedule_id) ?? []), row])
  return map
}

type CalendarRow = {
  id: string; source_weekly_run_id: string; bundle_schema: string; bundle_version: number; bundle: unknown
  asset_ids: string[]
  calendar_receipt: { confirmation: string; revision: number; communityEventIds?: string[] } | null
}

// Resolve the original weekly revision and only the immutable media manifest.
// This is one read alongside the calendar check, including queued legacy work.
// Original tasks have no idea IDs, so their receipt only distinguishes the
// presence of an idea bank. Do not fetch unrelated ideas, copy or binary data.
type VisualRow = { visual_review: VisualReviewSnapshot | null }
const visualColumns = `(SELECT jsonb_build_object(
  'run',jsonb_build_object('id',vr.id,'brandId',vr.brand_id,'ownerId',vr.owner_user_id,
    'version',vr.version,'week',to_char(vr.week_start,'YYYY-MM-DD'),'visualBrand',vr.payload#>'{basis,payload,understanding}'),
  'key',i.post_key,'payload',jsonb_build_object(
    'outline',vp.payload->'outline',
    'copies',jsonb_build_object(i.post_key,vp.payload->'copies'->i.post_key),
    'preparationEvidence',vp.payload->'preparationEvidence',
    'ideaBank',CASE WHEN jsonb_typeof(vp.payload->'ideaBank')='array' THEN '[]'::jsonb END),
  'assets',coalesce((SELECT jsonb_agg(jsonb_build_object('id',wa.id,'postKey',wa.post_key,
      'slot',wa.slot,'name',wa.name,'width',wa.width,'height',wa.height) ORDER BY va.ordinal)
    FROM social_publication_input_assets va JOIN weekly_post_assets wa ON wa.id=va.weekly_post_asset_id
    WHERE va.publication_input_id=i.id AND wa.run_id=vr.id AND wa.post_key=i.post_key AND wa.slot=va.ordinal),'[]'::jsonb))
  FROM weekly_planning_runs vr LEFT JOIN weekly_post_batches vp ON vp.run_id=vr.id
  WHERE vr.id=i.source_weekly_run_id AND vr.brand_id=i.brand_id AND vr.brand_id=s.brand_id) AS visual_review`

const calendarColumns = `i.source_weekly_run_id,i.bundle_schema,i.bundle_version,i.bundle,
  ARRAY(SELECT a.weekly_post_asset_id::text FROM social_publication_input_assets a WHERE a.publication_input_id=i.id ORDER BY a.ordinal) AS asset_ids,
  (SELECT w.payload FROM weekly_planning_events w WHERE w.run_id=i.source_weekly_run_id
    AND w.kind='publication-calendar-review' AND w.payload->>'scheduleId'=s.id
    ORDER BY (w.payload->>'revision')::int DESC NULLS LAST,w.id DESC LIMIT 1) AS calendar_receipt`

function receiptFor(row: CalendarRow, revision: number) {
  return row.calendar_receipt?.revision === revision ? row.calendar_receipt : null
}

function calendarInput(row: CalendarRow, revision: number, publishAt: string): CalendarPublication {
  return { scheduleId: row.id, revision, publishAt, assetIds: row.asset_ids,
    communityEventIds: receiptFor(row, revision)?.communityEventIds ?? [],
    bundle: decodeSocialPublicationBundle(row.bundle_schema, row.bundle_version, row.bundle) }
}

async function recordCalendarReview(client: PoolClient, runId: string, actorId: string,
  input: CalendarPublication, confirmations: readonly string[] = []) {
  const communityEventIds = selectedCommunityEvents(input.publishAt, input.communityEventIds)
  const hold = publicationCalendarHold(input)
  if (!hold) return
  if (!hold.confirmation || !confirmations.includes(hold.confirmation)) throw hold
  const receipt = { scheduleId: input.scheduleId, revision: input.revision, publishAt: input.publishAt, actorId,
    confirmation: hold.confirmation, note: hold.message, communityEventIds }
  await client.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'publication-calendar-review',$2::jsonb)", [runId, JSON.stringify(receipt)])
}

export class PostgresSocialPublicationStore implements SocialPublicationStore {
  constructor(private readonly pool: Pool) {}

  async saveSchedules(input: Parameters<SocialPublicationStore["saveSchedules"]>[0]) {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await assertBrand(client, input.ownerId, input.brandId)
      const approved = await client.query<{ version: number; week: string; payload: PostsPayload; visual_brand: VisualBrand }>(
        `SELECT p.payload,r.payload#>'{basis,payload,understanding}' AS visual_brand,r.version,to_char(r.week_start,'YYYY-MM-DD') AS week
        FROM weekly_post_batches p JOIN weekly_planning_runs r ON r.id=p.run_id
        WHERE p.run_id=$1 AND r.brand_id=$2 AND r.owner_user_id=$3 AND r.status='approved' AND p.status='ready'
          AND p.approved_at=$4::timestamptz AND p.approved_by_user_id=$5 FOR UPDATE OF p`,
      [input.sourceRunId, input.brandId, input.ownerId, input.approvalAt, input.approvalActorId])
      if (!approved.rowCount || input.actorId !== input.ownerId) throw new Error("Approved weekly content changed or access was denied")
      // Recheck under the same batch lock as uploads, so a replacement image
      // between the initial request and this transaction cannot inherit consent.
      const batch = approved.rows[0]!
      if (batch.payload.ideaBank || batch.payload.creative?.mode
        || batch.payload.outline?.posts.some(p => needsClientOriginal(p, batch.visual_brand))) {
        const run = { id: input.sourceRunId, brandId: input.brandId, ownerId: input.ownerId, week: batch.week, version: batch.version, visualBrand: batch.visual_brand }
        const checks = preparationView(run, batch.payload, await listPostAssets(client, input.ownerId, input.sourceRunId))
        if (checks.some(t => !t.answer && input.records.some(r => t.postKeys.includes(r.publication.postKey))))
          throw new Error("პოსტის პირობები შეიცვალა. კონტენტის გვერდზე თავიდან გადაამოწმეთ.")
      }
      const saved: PersistedSocialSchedule[] = []
      for (const item of input.records) {
        const p = item.publication
        if (p.brandId !== input.brandId || p.sourceWeeklyRunId !== input.sourceRunId || p.channel !== item.schedule.channel) {
          throw new Error("Publication input lineage mismatch")
        }
        const post = batch.payload.outline?.posts[weeklyPostIndex(p.postKey)]
        if (!post?.channels.some(c => c.channel === p.channel)
          || !batch.payload.copies[p.postKey]?.variants.some(v => v.channel === p.channel)) {
          throw new Error("Approved weekly post not found")
        }
        const account = await client.query(`SELECT a.id FROM social_publishing_accounts a JOIN social_provider_account_bindings b
          ON b.publishing_account_id=a.id AND b.channel=a.channel AND b.binding_status='active'
          JOIN social_provider_profiles profile ON profile.brand_id=b.brand_id AND profile.provider=b.provider AND profile.provider_profile_ref=b.provider_profile_ref
          WHERE a.id=$1 AND a.brand_id=$2 AND a.channel=$3 AND b.connection_status='connected' AND b.can_publish=true AND profile.status='active'`,
        [item.publishingAccountId, input.brandId, p.channel])
        if (!account.rowCount) throw new Error("Publishing account is not connected or cannot publish")
        const policy = await client.query<{ active: boolean }>("SELECT active FROM brand_channel_operating_policies WHERE brand_id=$1 AND channel=$2", [input.brandId, p.channel])
        if (policy.rows[0]?.active === false) throw new Error("Channel is inactive for future operation")
        await client.query(`INSERT INTO social_publication_inputs(id,brand_id,source_weekly_run_id,post_key,channel,content_id,
          content_brief_id,content_execution_spec_id,draft_id,draft_version,bundle_schema,bundle_version,bundle)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
          ON CONFLICT(id) DO UPDATE SET id=social_publication_inputs.id
          RETURNING id`, [p.id, p.brandId, p.sourceWeeklyRunId, p.postKey, p.channel, p.contentId, p.contentBriefId,
          p.contentExecutionSpecId, p.draftId, p.draftVersion, p.schema, p.version, JSON.stringify(p.bundle)])
        const canonical = await client.query(`SELECT id FROM social_publication_inputs
          WHERE id=$1 AND bundle_schema=$2 AND bundle_version=$3 AND bundle=$4::jsonb AND brand_id=$5 AND source_weekly_run_id=$6
            AND post_key=$7 AND channel=$8 AND draft_id=$9 AND draft_version=$10`,
        [p.id, p.schema, p.version, JSON.stringify(p.bundle), p.brandId, p.sourceWeeklyRunId, p.postKey, p.channel, p.draftId, p.draftVersion])
        if (!canonical.rowCount) throw new Error("Publication input is immutable")
        const required = p.bundle.draft.format === "staticPost" && p.bundle.contentExecutionSpec.visualDependency === "none" ? 0
          : p.bundle.draft.format === "carousel" || p.bundle.draft.format === "story" ? p.bundle.draft.frames.length : 1
        const assets = await client.query<{ id: string; slot: number }>(`SELECT id::text,slot FROM weekly_post_assets
          WHERE run_id=$1 AND post_key=$2 ORDER BY slot`, [input.sourceRunId, p.postKey])
        if (assets.rowCount !== required || assets.rows.some((row, ordinal) => row.slot !== ordinal)) throw new Error("mediaManifestIncomplete")
        for (const [ordinal, asset] of assets.rows.entries()) await client.query(`INSERT INTO social_publication_input_assets
          (publication_input_id,ordinal,weekly_post_asset_id,media_type) VALUES($1,$2,$3,'image/webp') ON CONFLICT DO NOTHING`, [p.id, ordinal, asset.id])
        const s = item.schedule
        await recordCalendarReview(client, input.sourceRunId, input.actorId, {
          scheduleId: s.id, revision: 0, publishAt: s.publishAt, bundle: p.bundle, assetIds: assets.rows.map(asset => asset.id),
          communityEventIds: item.communityEventIds ?? [],
        }, input.calendarConfirmations)
        const inserted = await client.query<ScheduleRow>(`INSERT INTO social_content_schedules(id,brand_id,publication_input_id,publishing_account_id,
          content_id,draft_id,draft_version,content_execution_spec_id,channel,"authorization",publish_at,scheduled_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
          ON CONFLICT(publication_input_id,publishing_account_id) DO NOTHING RETURNING *`, [s.id, input.brandId, p.id, item.publishingAccountId,
          s.contentId, s.draftId, s.draftVersion, s.contentExecutionSpecId, s.channel, JSON.stringify(s.authorization), s.publishAt, s.scheduledAt])
        let row = inserted.rows[0]
        if (!row) {
          row = (await client.query<ScheduleRow>("SELECT * FROM social_content_schedules WHERE publication_input_id=$1 AND publishing_account_id=$2", [p.id, item.publishingAccountId])).rows[0]!
          if (row.id !== s.id || row.publish_at.toISOString() !== s.publishAt) throw new Error("Schedule already exists with different input")
        }
        const schedule = scheduleFrom(row)
        saved.push({ schedule, postKey: p.postKey, publishingAccountId: row.publishing_account_id, brandId: row.brand_id,
          lifecycle: createInitialSocialContentScheduleLifecycleState(schedule) })
      }
      await client.query("COMMIT")
      return saved
    } catch (error) { await client.query("ROLLBACK"); throw error } finally { client.release() }
  }

  async listSchedules(scope: { ownerId: string; brandId: string; sourceRunId?: string }) {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await assertBrand(client, scope.ownerId, scope.brandId)
      const rows = await client.query<ScheduleRow & CalendarRow & VisualRow & { finished: boolean }>(`SELECT s.*,i.post_key,${calendarColumns},${visualColumns},
        EXISTS (SELECT 1 FROM social_publish_attempts a JOIN social_publish_results r ON r.attempt_id=a.id
          WHERE a.schedule_id=s.id AND (r.status IN ('published','permanentFailure') OR EXISTS (
            SELECT 1 FROM social_publish_reconciliations c WHERE c.attempt_id=a.id
            AND (c.status='publicationFound' OR (c.status='publicationFailed' AND c.failure_type='permanent'))
          ))) AS finished
        FROM social_content_schedules s JOIN social_publication_inputs i ON i.id=s.publication_input_id
        WHERE s.brand_id=$1 AND ($2::uuid IS NULL OR i.source_weekly_run_id=$2::uuid) ORDER BY s.publish_at,s.id`, [scope.brandId, scope.sourceRunId ?? null])
      const events = await eventsFor(client, rows.rows.map((row) => row.id))
      await client.query("COMMIT")
      const now = new Date().toISOString()
      return rows.rows.map((row) => {
        const schedule = scheduleFrom(row)
        const state = lifecycle(schedule, events.get(row.id) ?? [])
        const receipt = receiptFor(row, state.revision)
        const warning = !row.finished && state.status === "scheduled" && publicationCalendarHold(
          calendarInput(row, state.revision, state.publishAt), receipt ? [receipt.confirmation] : [],
          Date.parse(state.publishAt) <= Date.parse(now) ? now : undefined)
        const reason = warning ? warning.message : !row.finished && state.status === "scheduled"
          ? scheduledVisualHold(row.visual_review, row.asset_ids, now) : null
        return { schedule, postKey: row.post_key!, publishingAccountId: row.publishing_account_id,
          brandId: row.brand_id, lifecycle: state, ...(reason ? { calendarWarning: reason } : {}) }
      })
    } catch (error) { await client.query("ROLLBACK"); throw error } finally { client.release() }
  }

  async appendScheduleEvent(scope: Parameters<SocialPublicationStore["appendScheduleEvent"]>[0], event: SocialContentScheduleEvent) {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await assertBrand(client, scope.ownerId, scope.brandId)
      const row = await client.query<CalendarRow>(`SELECT s.id,${calendarColumns} FROM social_content_schedules s
        JOIN social_publication_inputs i ON i.id=s.publication_input_id WHERE s.id=$1 AND s.brand_id=$2 FOR UPDATE OF s`, [event.scheduleId, scope.brandId])
      const record = row.rows[0]
      if (!record || event.changedBy !== scope.ownerId) throw new Error("Schedule access denied")
      if (event.type === "rescheduled") await recordCalendarReview(client, record.source_weekly_run_id, scope.ownerId,
        { ...calendarInput(record, event.revision, event.publishAt), communityEventIds: scope.communityEventIds ?? [] },
        scope.calendarConfirmations)
      await client.query(`INSERT INTO social_content_schedule_events(id,schedule_id,revision,event_type,publish_at,actor_user_id,occurred_at,reason)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING`, [event.id, event.scheduleId, event.revision, event.type,
        event.type === "rescheduled" ? event.publishAt : null, event.changedBy, event.createdAt, event.type === "cancelled" ? event.reason ?? null : null])
      await client.query("COMMIT")
    } catch (error) { await client.query("ROLLBACK"); throw error } finally { client.release() }
  }

  async claimDue(now: string, maxAttempts: number, limit = 20): Promise<readonly DueSocialPublication[]> {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid publish queue policy")
    // A held post does not consume an attempt or starve unrelated jobs.
    const due: DueSocialPublication[] = []
    for (let offset = 0; due.length < limit; offset += limit) {
      const rows = await this.pool.query<ScheduleRow & CalendarRow & VisualRow & {
      provider: string; provider_account_ref: string; connection_status: string; can_publish: boolean; profile_status: string; last_attempt: number | null; calendar_holds: number | null;
      last_status: string | null; retry_after: Date | null; event_type: string | null; event_publish_at: Date | null; revision: number }>(`
      WITH latest_event AS (SELECT DISTINCT ON (schedule_id) schedule_id,event_type,publish_at,revision FROM social_content_schedule_events ORDER BY schedule_id,revision DESC),
      latest_attempt AS (
        SELECT a.schedule_id,max(a.attempt_number) AS attempt_number,
          count(*) FILTER (WHERE j.state='readyToDispatch' AND j.dispatch_started_at IS NULL
            AND r.status='retryableFailure' AND r.error_code IN ('calendarReviewRequired','calendarReviewUnavailable'))::int AS calendar_holds
        FROM social_publish_attempts a LEFT JOIN social_provider_publish_requests j ON j.attempt_id=a.id
        LEFT JOIN social_publish_results r ON r.attempt_id=a.id GROUP BY a.schedule_id),
      terminal AS (SELECT a.schedule_id,a.attempt_number,r.status,r.retry_after FROM social_publish_attempts a JOIN social_publish_results r ON r.attempt_id=a.id
        JOIN latest_attempt l ON l.schedule_id=a.schedule_id AND l.attempt_number=a.attempt_number),
      reconciled AS (SELECT DISTINCT ON (c.attempt_id) a.schedule_id,c.status,c.failure_type FROM social_publish_reconciliations c
        JOIN social_publish_attempts a ON a.id=c.attempt_id JOIN latest_attempt l ON l.schedule_id=a.schedule_id AND l.attempt_number=a.attempt_number
        WHERE c.status IN ('publicationFound','confirmedAbsent','publicationFailed') ORDER BY c.attempt_id,c.checked_at DESC,c.id DESC)
      SELECT s.*,i.post_key,${calendarColumns},${visualColumns},b.provider,b.provider_account_ref,b.connection_status,b.can_publish,p.status AS profile_status,
        l.attempt_number AS last_attempt,l.calendar_holds,t.status AS last_status,t.retry_after,e.event_type,e.publish_at AS event_publish_at,coalesce(e.revision,0) AS revision
      FROM social_content_schedules s JOIN social_publication_inputs i ON i.id=s.publication_input_id
      LEFT JOIN latest_event e ON e.schedule_id=s.id LEFT JOIN latest_attempt l ON l.schedule_id=s.id LEFT JOIN terminal t ON t.schedule_id=s.id
      LEFT JOIN reconciled c ON c.schedule_id=s.id
      JOIN social_provider_account_bindings b ON b.publishing_account_id=s.publishing_account_id AND b.channel=s.channel AND b.binding_status='active'
      JOIN social_provider_profiles p ON p.brand_id=b.brand_id AND p.provider=b.provider AND p.provider_profile_ref=b.provider_profile_ref
      LEFT JOIN brand_channel_operating_policies policy ON policy.brand_id=s.brand_id AND policy.channel=s.channel
      WHERE coalesce(e.event_type,'rescheduled')<>'cancelled' AND coalesce(e.publish_at,s.publish_at)<=$1::timestamptz
        AND b.connection_status='connected' AND b.can_publish=true AND p.status='active' AND coalesce(policy.active,true)=true
        AND (l.attempt_number IS NULL OR (t.status='retryableFailure' AND l.attempt_number-l.calendar_holds<$2 AND (t.retry_after IS NULL OR t.retry_after<=$1::timestamptz))
          OR (t.status='unknownOutcome' AND l.attempt_number-l.calendar_holds<$2 AND (c.status='confirmedAbsent' OR (c.status='publicationFailed' AND c.failure_type='retryable'))))
      ORDER BY coalesce(e.publish_at,s.publish_at),s.id LIMIT $3 OFFSET $4`, [now, maxAttempts, limit, offset])
      for (const row of rows.rows) {
        const schedule = scheduleFrom(row)
        const revision = Number(row.revision)
        const publishAt = (row.event_publish_at ?? row.publish_at).toISOString() as IsoDateTime
        const state = { scheduleId: schedule.id, contentId: schedule.contentId, draftId: schedule.draftId, draftVersion: schedule.draftVersion,
          revision, status: "scheduled" as const, publishAt }
        // Preserve monotone durable IDs even when the calendar held a prepared job before dispatch.
        const attemptNumber = (row.last_attempt ?? 0) + 1
        const candidate = calendarInput(row, revision, publishAt)
        const receipt = receiptFor(row, revision)
        if (publicationCalendarHold(candidate, receipt ? [receipt.confirmation] : [], now)) continue
        if (scheduledVisualHold(row.visual_review, row.asset_ids, now)) continue
        due.push({ schedule, postKey: row.post_key!, publishingAccountId: row.publishing_account_id, brandId: row.brand_id, lifecycle: state,
          assetIds: row.asset_ids, ...(receipt ? { calendarConfirmation: receipt.confirmation, communityEventIds: receipt.communityEventIds ?? [] } : {}),
          bundle: candidate.bundle, provider: row.provider,
          publishingAccount: { id: row.publishing_account_id, channel: row.channel, providerAccountRef: row.provider_account_ref, connected: true } as SocialPublishingAccount,
          calendarHolds: row.calendar_holds ?? 0, attemptNumber, attemptId: stable("attempt", [row.id, attemptNumber]) as SocialContentPublishAttemptId,
          resultId: stable("result", [row.id, attemptNumber]) as SocialContentPublishResultId })
        if (due.length >= limit) break
      }
      if (rows.rows.length < limit) break
    }
    return due
  }

  /** Final check after uploading assets, including a local midnight or reschedule during upload. */
  async beforeDispatch(attempt: SocialContentPublishAttempt, now: () => string) {
    const result = await this.pool.query<CalendarRow & VisualRow & { revision: number; event_type: string | null; publish_at: Date }>(
      `SELECT s.id,${calendarColumns},${visualColumns},coalesce(e.revision,0) AS revision,e.event_type,coalesce(e.publish_at,s.publish_at) AS publish_at
       FROM social_content_schedules s JOIN social_publication_inputs i ON i.id=s.publication_input_id
       LEFT JOIN LATERAL (SELECT * FROM social_content_schedule_events WHERE schedule_id=s.id ORDER BY revision DESC LIMIT 1) e ON true
       WHERE s.id=$1 AND s.publishing_account_id=$2 AND s.draft_id=$3 AND s.draft_version=$4`,
      [attempt.scheduleId, attempt.publishingAccountId, attempt.draftId, attempt.draftVersion])
    const row = result.rows[0]
    if (!row || row.event_type === "cancelled" || row.revision !== attempt.scheduleRevision ||
      row.publish_at.getTime() !== Date.parse(attempt.publishAt)) return "განრიგი შეიცვალა. პოსტი არ გაგზავნილა."
    const receipt = receiptFor(row, row.revision)
    const at = now()
    const held = publicationCalendarHold(calendarInput(row, row.revision, row.publish_at.toISOString()),
      receipt ? [receipt.confirmation] : [], at)
    return held?.message ?? scheduledVisualHold(row.visual_review, row.asset_ids, at)
  }
}

export class PostgresPublicationAssetSource implements PublicationAssetSource {
  constructor(private readonly pool: Pool) {}
  async load(attempt: { scheduleId: string }): Promise<readonly PublishableAsset[]> {
    const rows = await this.pool.query(`SELECT a.weekly_post_asset_id::text AS "sourceAssetId",w.name AS filename,a.media_type AS "contentType",w.content AS bytes
      FROM social_content_schedules s JOIN social_publication_input_assets a ON a.publication_input_id=s.publication_input_id
      JOIN weekly_post_assets w ON w.id=a.weekly_post_asset_id WHERE s.id=$1 ORDER BY a.ordinal`, [attempt.scheduleId])
    return rows.rows.map((row) => ({ sourceAssetId: row.sourceAssetId, filename: row.filename, contentType: row.contentType, bytes: Buffer.from(row.bytes) }))
  }
}
