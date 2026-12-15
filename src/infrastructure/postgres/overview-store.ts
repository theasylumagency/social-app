import type { Pool, PoolClient } from "pg"
import type { Channel } from "../../application/analytics/brand-overview"

export type AccountScope = { id:string; profile:string; account:string; channel:Channel; allowed:boolean }

/** Provider identifiers stay on the server. Authorize before looking in the metrics cache. */
export async function overviewAccounts(pool: Pool | PoolClient, owner: string, brand: string) {
  return (await pool.query<AccountScope>(`
    SELECT a.id, a.provider_account_ref AS account, a.provider_profile_ref AS profile, a.channel,
           (a.can_fetch_analytics AND p.status='active') AS allowed
    FROM social_provider_account_bindings a
    JOIN social_provider_profiles p USING(brand_id,provider,provider_profile_ref)
    JOIN brands b ON b.id=a.brand_id JOIN workspaces w ON w.id=b.workspace_id
    LEFT JOIN brand_profiles bp ON bp.brand_id=b.id
    WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT COALESCE(bp.archived,false)
      AND EXISTS (SELECT 1 FROM sandbox_checkouts c WHERE c.workspace_id=w.id AND c.state='approved'
        AND c.demo_refund_at IS NULL AND c.demo_expired_at IS NULL AND c.cycle_end>now())
      AND a.provider='zernio' AND a.binding_status='active' AND a.connection_status='connected'
    ORDER BY a.channel,a.id`,[owner,brand])).rows
}

/** These exceptions are current, regardless of the period selected in the chart. */
export async function overviewActions(pool: Pool, owner: string, brand: string, week: string) {
  const {rows}=await pool.query<{pending:string[];failed:number;connection:boolean}>(`
    WITH scope AS (
      SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id
      WHERE w.owner_user_id=$1 AND b.id=$2
    ), latest AS (
      SELECT DISTINCT ON (s.id) a.id FROM social_content_schedules s
      JOIN scope ON s.brand_id=scope.id JOIN social_publish_attempts a ON a.schedule_id=s.id
      WHERE NOT EXISTS (SELECT 1 FROM social_content_schedule_events e WHERE e.schedule_id=s.id AND e.event_type='cancelled')
      ORDER BY s.id,a.attempted_at DESC,a.attempt_number DESC
    )
    SELECT ARRAY(SELECT item->>'title' FROM weekly_planning_runs r JOIN scope ON scope.id=r.brand_id
      JOIN weekly_post_batches t ON t.run_id=r.id
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.payload#>'{outline,posts}')='array'
        THEN t.payload#>'{outline,posts}' ELSE '[]'::jsonb END) item
      WHERE r.owner_user_id=$1 AND r.status='approved' AND r.week_start >= $3::date
        AND t.status='ready' AND t.approved_at IS NULL AND item->>'title' IS NOT NULL ORDER BY r.week_start) AS pending,
    (SELECT COUNT(*)::int FROM latest JOIN social_publish_results r ON r.attempt_id=latest.id
       WHERE r.status IN ('permanentFailure','unknownOutcome','retryableFailure')
       AND NOT EXISTS (SELECT 1 FROM social_publish_reconciliations c
         WHERE c.attempt_id=latest.id AND c.status='publicationFound')) AS failed,
    EXISTS(SELECT 1 FROM social_provider_account_bindings a JOIN scope ON scope.id=a.brand_id
       WHERE a.binding_status='active' AND a.connection_status='error') AS connection`,[owner,brand,week])
  return rows[0]!
}
