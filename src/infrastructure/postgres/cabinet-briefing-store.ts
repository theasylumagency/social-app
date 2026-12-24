import type { Pool } from "pg"
import type { Channel } from "../../application/analytics/brand-overview"
import type { Placement } from "../../lib/brand/week"

export type BriefingData = {
  objective: string | null
  summary: string | null
  focus: string | null
  items: Placement[] | null
  note: string | null
  drafts: string[]
  approved: boolean
  due: Channel | null
}

/**
 * A passive read, even on the first visit. Opening the home page must not
 * create a week, propose a strategy or trigger studio work. Project titles
 * only for posts with actual copy. An initial outline is not a post batch.
 */
export async function readBriefing(pool:Pool,owner:string,brand:string,week:string){
  const {rows}=await pool.query<BriefingData>(`
    SELECT COALESCE(
        (SELECT plan->>'objective' FROM cabinet_strategy_events
          WHERE actor_id=$1 AND brand_id=b.id AND kind IN ('approved','proposal')
          ORDER BY id DESC LIMIT 1),
        (SELECT payload#>>'{proposal,objective}' FROM social_strategies
          WHERE owner_user_id=$1 AND brand_id=b.id AND status IN ('approved','proposed')
          ORDER BY revision DESC LIMIT 1)
      ) AS objective,
      (SELECT payload#>>'{understanding,summary}' FROM brand_discovery_sessions
        WHERE owner_user_id=$1 AND brand_id=b.id AND status IN ('ready','confirmed')
        ORDER BY updated_at DESC LIMIT 1) AS summary,
      COALESCE(v.body->>'focus',CASE WHEN t.payload->>'outlineOnly' IS DISTINCT FROM 'true' THEN r.focus END,
        (SELECT body FROM brand_work_notes WHERE brand_id=b.id AND section='week' AND period=$3::date::text)
      ) AS focus,
      v.body->'items' AS items,
      (SELECT body FROM brand_work_notes WHERE brand_id=b.id AND section='content' AND period=$3::date::text) AS note,
      ARRAY(SELECT post->>'title' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.payload#>'{outline,posts}')='array'
          THEN t.payload#>'{outline,posts}' ELSE '[]'::jsonb END) WITH ORDINALITY AS entries(post,n)
        WHERE t.payload->>'outlineOnly' IS DISTINCT FROM 'true' AND post->>'title' IS NOT NULL
          AND jsonb_typeof(t.payload->'copies'->('p'||n::text)->'variants'->0)='object'
        ORDER BY n) AS drafts,
      t.approved_at IS NOT NULL AS approved,
      (SELECT s.channel FROM social_content_schedules s
        LEFT JOIN LATERAL (SELECT event_type,publish_at FROM social_content_schedule_events
          WHERE schedule_id=s.id ORDER BY revision DESC LIMIT 1) e ON true
        WHERE s.brand_id=b.id AND e.event_type IS DISTINCT FROM 'cancelled'
          AND COALESCE(e.publish_at,s.publish_at) BETWEEN now() AND now()+interval '24 hours'
          AND NOT EXISTS (SELECT 1 FROM social_publish_attempts a WHERE a.schedule_id=s.id)
          AND NOT EXISTS (SELECT 1 FROM social_provider_account_bindings a
            WHERE a.brand_id=b.id AND a.publishing_account_id=s.publishing_account_id AND a.channel=s.channel
              AND a.binding_status='active' AND a.connection_status='connected' AND a.can_publish)
        ORDER BY COALESCE(e.publish_at,s.publish_at) LIMIT 1) AS due
    FROM brands b JOIN workspaces w ON w.id=b.workspace_id
    LEFT JOIN brand_profiles p ON p.brand_id=b.id
    LEFT JOIN LATERAL (SELECT body FROM cabinet_week_versions
      WHERE owner_id=$1 AND brand_id=b.id AND week_start=$3::date ORDER BY id DESC LIMIT 1) v ON true
    LEFT JOIN LATERAL (
      SELECT id,COALESCE(payload#>>'{plan,objective,objective}',payload#>>'{objective,objective}') AS focus
      FROM weekly_planning_runs WHERE owner_user_id=$1 AND brand_id=b.id AND week_start=$3::date
        AND status IN ('approved','ready') ORDER BY (status='approved') DESC,version DESC LIMIT 1
    ) r ON true
    LEFT JOIN weekly_post_batches t ON t.run_id=r.id AND t.status='ready'
    WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT COALESCE(p.archived,false)
      AND EXISTS (SELECT 1 FROM billing_access c WHERE c.workspace_id=w.id AND c.state='approved'
        AND c.demo_refund_at IS NULL AND c.demo_expired_at IS NULL AND c.cycle_end>now())`,[owner,brand,week])
  return rows[0]??null
}
