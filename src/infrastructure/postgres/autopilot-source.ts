import type { Pool, PoolClient } from "pg"
import { evaluateWeek, type Candidate, type WeeklySnapshot } from "../../application/publishing/autopilot-policy"
import { currentMourningDeclarations } from "../../blueprints/social/calendar/declarations.server"

export type { Candidate }

// One statement gives dispatch a consistent source snapshot. A writer audit is
// needed per placement and both reviews must follow that write. "ready" alone
// can mean a free outline, or a completed repair pass with unresolved issues.
const snapshot = `
  SELECT r.id,r.owner_user_id AS "ownerId",r.brand_id AS "brandId",r.version,
         to_char(r.week_start,'YYYY-MM-DD') AS week,r.payload,p.payload AS batch,
         audit.written,audit.reviewed,
         ARRAY(SELECT i.post_key FROM social_publication_inputs i
               WHERE i.source_weekly_run_id=r.id AND i.channel='instagram') AS scheduled,
         (EXISTS (SELECT 1 FROM cabinet_week_versions v WHERE v.brand_id=r.brand_id AND v.owner_id=$1
                   AND v.week_start=r.week_start AND (v.accepted OR v.source='edited') AND v.created_at>=r.created_at)
          OR EXISTS (SELECT 1 FROM cabinet_strategy_events e WHERE e.brand_id=r.brand_id AND e.actor_id=$1
                     AND e.kind='approved' AND e.recorded_at>=r.created_at)
          OR EXISTS (SELECT 1 FROM brand_channel_operating_policies c WHERE c.brand_id=r.brand_id
                     AND c.channel='instagram' AND NOT c.active)
          OR EXISTS (SELECT 1 FROM brand_operating_rules o WHERE o.brand_id=r.brand_id
                     AND o.status='active' AND o.activated_at>p.updated_at)) AS changed,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'postKey',a.post_key,
             'slot',a.slot,'width',a.width,'height',a.height,'name',a.name,
             'digest',CASE WHEN octet_length(a.content)>0 THEN encode(sha256(a.content),'hex') END)
             ORDER BY a.post_key,a.slot) FROM weekly_post_assets a WHERE a.run_id=r.id),'[]') AS assets
  FROM weekly_planning_runs r
  JOIN weekly_post_batches p ON p.run_id=r.id AND p.status='ready' AND p.step='ready' AND p.error IS NULL
  JOIN brands b ON b.id=r.brand_id
  JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
  JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified"
  LEFT JOIN brand_profiles bp ON bp.brand_id=b.id
  JOIN social_strategies s ON s.id::text=r.payload#>>'{socialStrategy,id}' AND s.brand_id=b.id
      AND s.owner_user_id=r.owner_user_id AND s.status='approved' AND s.id<>r.id
  JOIN LATERAL (SELECT d.session_id,d.revision FROM brand_dossiers d
                 WHERE d.brand_id=b.id ORDER BY d.id DESC LIMIT 1) foundation
    ON foundation.session_id::text=r.payload#>>'{basis,sessionId}'
    AND foundation.revision::text=r.payload#>>'{basis,revision}'
  CROSS JOIN LATERAL (
    WITH latest AS (
      SELECT DISTINCT ON (m.step) m.step,m.created_at,m.validation_errors FROM weekly_planning_model_runs m
      WHERE m.run_id=r.id AND (m.step IN ('post_review','post_editorial') OR m.step ~ '^post_writer_p([1-9]|1[0-5])$')
      ORDER BY m.step,m.created_at DESC,m.id DESC
    )
    SELECT array_agg(substr(writer.step,13)) AS written,
           coalesce(array_agg(substr(writer.step,13)) FILTER (WHERE
             (SELECT count(*) FROM latest checkrun WHERE checkrun.step IN ('post_review','post_editorial')
                AND checkrun.validation_errors='[]' AND checkrun.created_at>=writer.created_at)=2),'{}') AS reviewed
    FROM latest writer WHERE writer.step LIKE 'post_writer_%' AND writer.validation_errors='[]'
  ) audit
  WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND NOT coalesce(bp.archived,false)
    AND r.created_at >= $3 AND r.created_at <= $4 AND r.status IN ('ready','approved')
    AND r.step='ready' AND r.error IS NULL AND audit.written IS NOT NULL
    AND r.week_start=date_trunc('week',$4::timestamptz AT TIME ZONE 'Asia/Tbilisi')::date
    AND EXISTS (SELECT 1 FROM billing_access c WHERE c.workspace_id=w.id AND c.state='approved'
                AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_start<=$4 AND c.cycle_end>$4)
    AND NOT EXISTS (SELECT 1 FROM free_studies f WHERE f.owner_id=r.owner_user_id AND f.input#>>'{flow,id}'=r.id::text)
    AND NOT EXISTS (SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id
                    AND n.week_start=r.week_start AND n.version>r.version)
`

export async function weeklyCandidates(db: Pool | PoolClient, ownerId: string, brandId: string, since: Date,
  now: Date): Promise<Candidate[]> {
  if (!ownerId || !brandId || !(since <= now)) return []
  const { rows } = await db.query<WeeklySnapshot>(snapshot, [ownerId, brandId, since, now])
  if (rows.length !== 1) return []
  let declarations
  try { declarations = currentMourningDeclarations() }
  catch { declarations = null } // Suspend and notify instead of silently ignoring a missing event source.
  return evaluateWeek(rows[0]!, since, now, declarations)
}

/** Re-read the current week, not a cached candidate or client-submitted draft. */
export async function verifyCandidate(db: Pool | PoolClient, ownerId: string, brandId: string, since: Date,
  now: Date, runId: string, key: string): Promise<Candidate | null> {
  const current = await weeklyCandidates(db, ownerId, brandId, since, now)
  return current.find(c => c.runId === runId && c.key === key) ?? null
}
