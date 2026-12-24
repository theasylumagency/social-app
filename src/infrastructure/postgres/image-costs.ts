import type { Pool, PoolClient } from "pg"
import type { Month } from "../../application/admin-console/model"
import { summarizeImages, type ImageAttempt } from "../../application/admin-console/image-costs"

// An additional view of the same calls already in model_usage. Never add its
// total to the general ledger. No prompts, image bytes or customer payment data.
export async function readImageCosts(db: Pool | PoolClient, month: Pick<Month, "from" | "to">, pilot = false) {
  const { rows } = await db.query<ImageAttempt & { project: string | null }>(`
    SELECT w.owner_user_id AS owner, coalesce(g.brand_id,g.metadata->>'firstAttachedBrandId') AS brand,
      p.name, nullif(btrim(g.metadata->>'project'),'') AS project, to_char(g.completed_at AT TIME ZONE 'Asia/Tbilisi','YYYY-MM-DD') AS day,
      coalesce(nullif(g.metadata->>'returnedModel',''),g.model) AS model, g.quality, g.aspect_ratio AS aspect,
      g.metadata#>'{usage,input_tokens}' AS input, g.metadata#>'{usage,output_tokens}' AS output,
      g.provider_cost_usd::text AS billed, g.metadata#>'{exchange,rate}' AS rate,
      g.status='succeeded' AS delivered,
      CASE WHEN g.metadata ? 'firstAttachedAt' THEN true WHEN g.metadata ? 'attachmentTracking' THEN false END AS used,
      EXISTS (SELECT 1 FROM visual_credit_ledger l WHERE l.generation_id=g.id AND l.reason='generation_success') AS debited,
      coalesce(g.sandbox_order, EXISTS (SELECT 1 FROM sandbox_checkouts c WHERE c.workspace_id=g.workspace_id AND c.cycle_start<=g.started_at
        AND c.cycle_end>g.started_at AND (c.demo_expired_at IS NULL OR c.demo_expired_at>g.started_at)
        AND (c.demo_refund_at IS NULL OR c.demo_refund_at>g.started_at))) AS sandbox
    FROM visual_generations g JOIN workspaces w ON g.workspace_id=w.id
    LEFT JOIN brand_profiles p ON p.brand_id=coalesce(g.brand_id,g.metadata->>'firstAttachedBrandId')
    WHERE g.started_at IS NOT NULL AND g.completed_at >= $1 AND g.completed_at < $2`,
  pilot ? ["2026-12-24T00:00:00+04:00", "2027-01-15T00:00:00+04:00"] : [month.from, month.to])
  // PostgreSQL text cannot contain NUL, so a project cannot collide with a
  // real brand ID or with the same project under another brand.
  const attempts = pilot ? rows.filter(r => r.sandbox) : rows
  return summarizeImages(attempts.map(r => r.project ? {
    ...r, brand: (r.brand ?? "") + "\u0000" + r.project, name: [r.name, r.project].filter(Boolean).join(" · "),
  } : r))
}
