import type { PoolClient } from "pg"
import { illustrationReserve, type Schedule } from "../../application/illustration-reserve"

// All active brands in the locked workspace share the same allowance. Select
// only one schedule per brand/week and never load image bytes or post copy.
export async function workspaceReserve(db: PoolClient, workspace:string,end:Date) {
  const {today,until}=(await db.query<{today:string;until:string}>(`
    SELECT to_char(now() AT TIME ZONE 'Asia/Tbilisi','YYYY-MM-DD') today,
      to_char((($1::timestamptz-interval '1 microsecond') AT TIME ZONE 'Asia/Tbilisi')::date+1,'YYYY-MM-DD') until`,[end])).rows[0]!
  const plans=await db.query<Schedule>(`
  WITH active AS (
    SELECT b.id FROM brands b LEFT JOIN brand_profiles p ON p.brand_id=b.id
    WHERE b.workspace_id=$1 AND NOT coalesce(p.archived,false)
  ), options AS (
    SELECT r.brand_id brand,r.week_start,r.id run,NULL::bigint rev,
      t.payload#>'{outline,posts}' items, t.updated_at changed, t.approved_at IS NOT NULL accepted
    FROM weekly_planning_runs r JOIN active a ON a.id=r.brand_id
      JOIN weekly_post_batches t ON t.run_id=r.id
    WHERE r.status IN ('ready','approved') AND jsonb_typeof(t.payload#>'{outline,posts}')='array'
      AND t.status<>'failed' AND t.payload->>'outlineOnly' IS DISTINCT FROM 'true'
    UNION ALL
    SELECT brand_id,week_start,NULL,v.id,body->'items',created_at,accepted
    FROM cabinet_week_versions v JOIN active a ON a.id=v.brand_id
    WHERE jsonb_typeof(body->'items')='array'
      AND NOT EXISTS (SELECT 1 FROM cabinet_week_versions n WHERE n.brand_id=v.brand_id AND n.week_start=v.week_start AND n.id>v.id)
  ), plans AS (
    SELECT DISTINCT ON (brand,week_start) * FROM options
    WHERE week_start>=date_trunc('week',$2::date)::date-28 AND week_start<$3::date
    ORDER BY brand,week_start,accepted DESC,changed DESC
  )
  SELECT brand,to_char(week_start,'YYYY-MM-DD') week,items,
    ARRAY(SELECT post_key||':'||slot FROM weekly_post_assets WHERE run_id=p.run
      UNION SELECT (target->>'postKey')||':'||(target->>'slot') FROM visual_generations
        WHERE workspace_id=$1 AND target->>'runId'=p.run::text AND status IN ('pending','succeeded')) covered,
    ARRAY(SELECT q.post_key FROM weekly_video_production q JOIN reel_movies m ON m.job_id=q.job_id
      WHERE q.run_id=p.run OR q.revision_id=p.rev) made
  FROM plans p`,[workspace,today,until])
  return illustrationReserve(plans.rows,today,until)
}
