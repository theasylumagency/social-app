import type { PoolClient } from "pg"

/** UNDA's stored publication state only. A reset must lock its own brand row
 * first, then run this read in the same transaction as the cycle change.
 * Never infer a remote cancellation from a disconnected account or a past date. */
export async function publishingIdle(db: PoolClient, owner: string, brand: string): Promise<boolean> {
  const result = await db.query<{idle:boolean}>(`
    WITH owned AS (
      SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id
      WHERE w.owner_user_id=$1 AND b.id=$2
        AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)
    ), schedules AS (
      SELECT s.id,s.publishing_account_id,s.channel FROM social_content_schedules s
      JOIN owned b ON b.id=s.brand_id
    ), attempts AS (
      SELECT a.schedule_id,a.attempt_number,r.status,c.status AS resolution,c.failure_type
      FROM schedules s JOIN social_publish_attempts a
        ON a.schedule_id=s.id AND a.publishing_account_id=s.publishing_account_id AND a.channel=s.channel
      LEFT JOIN social_publish_results r ON r.attempt_id=a.id
      LEFT JOIN LATERAL (
        SELECT status,failure_type FROM social_publish_reconciliations
        WHERE attempt_id=a.id AND unknown_result_id=r.id
          AND status IN ('publicationFound','publicationFailed','confirmedAbsent')
        ORDER BY checked_at DESC,id DESC LIMIT 1
      ) c ON true
    )
    SELECT EXISTS (SELECT 1 FROM owned)
      -- A Facebook draft time is a preview. A scheduled native post is already at Meta.
      AND NOT EXISTS (
        SELECT 1 FROM facebook_spaces f JOIN facebook_posts p ON p.space=f.space
        WHERE f.owner_id=$1 AND f.brand_id=$2 AND f.expires_at IS NULL
          AND p.status NOT IN ('draft','published','rejected')
      )
      -- The direct uploader grants permission while the scheduled job is still a draft.
      AND NOT EXISTS (
        SELECT 1 FROM direct_channel_jobs j WHERE j.owner_id=$1 AND j.brand_id=$2
          AND (j.state NOT IN ('draft','published','failed')
            OR (j.state='draft' AND j.scheduled_at IS NOT NULL))
      )
      -- Even a later cancellation cannot resolve an already dispatched attempt.
      AND NOT EXISTS (
        SELECT 1 FROM attempts WHERE status IS NULL OR (status='unknownOutcome' AND resolution IS NULL)
      )
      AND NOT EXISTS (
        SELECT 1 FROM schedules s
        LEFT JOIN LATERAL (
          SELECT event_type FROM social_content_schedule_events
          WHERE schedule_id=s.id ORDER BY revision DESC LIMIT 1
        ) e ON true
        LEFT JOIN LATERAL (
          SELECT * FROM attempts WHERE schedule_id=s.id ORDER BY attempt_number DESC LIMIT 1
        ) a ON true
        WHERE e.event_type IS DISTINCT FROM 'cancelled'
          AND (a.status IN ('published','permanentFailure') OR a.resolution='publicationFound'
            OR (a.resolution='publicationFailed' AND a.failure_type='permanent')) IS NOT TRUE
      ) AS idle`, [owner,brand])
  return result.rows[0]?.idle === true
}
