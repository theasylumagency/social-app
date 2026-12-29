import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import { createHash, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { needsClientOriginal, ORIGINAL_REQUIRED, type VisualBrand } from "../../blueprints/social/weekly-planning/visual-source"
import type { PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { creditCostForSuccessfulGeneration, VISUAL_LEASE_SECONDS, VisualError, type VisualPolicy } from "../../application/visuals/policy"
import type { GeneratedVisual, VisualGeneration, VisualInput, VisualTarget } from "../../application/visuals/types"
import { queueCreditTopUp } from "../../lib/billing/credit-queue"
import { lockedVisualWallet, lockVisualWorkspace, seedDemoCreditsIfNeeded } from "./visual-credit-store"
import type { WorkspaceAccess } from "./workspace-store"

type Row = { id: string; workspace_id: string; brand_id: string | null; prompt: string; model: string; quality: VisualPolicy["quality"]; aspect_ratio: VisualInput["aspectRatio"]; request_kind: VisualInput["requestKind"]; target: VisualTarget | null; status: VisualGeneration["status"]; error_message: string | null; created_at: Date; completed_at: Date | null; width: number | null; height: number | null; request_fingerprint: string; lease_token: string | null }
const projection = (r: Row): VisualGeneration => ({ id: r.id, brandId: r.brand_id, prompt: r.prompt, model: r.model, requestKind: r.request_kind, target: r.target, status: r.status, error: r.error_message,
  imageUrl: r.status === "succeeded" ? `/cabinet/brand?visual=asset&id=${r.id}` : null, width: r.width ?? null, height: r.height ?? null, createdAt: r.created_at.toISOString(), completedAt: r.completed_at?.toISOString() ?? null })

async function validateTarget(c: PoolClient, access: WorkspaceAccess, input: VisualInput) {
  if (input.brandId) {
    const brand = await c.query("SELECT id FROM brands WHERE id=$1 AND workspace_id=$2", [input.brandId, access.workspaceId])
    if (!brand.rowCount) throw new VisualError("not_found", "ბრენდი ვერ მოიძებნა.", 404)
  }
  if (!input.target) return input.brandId
  const t = input.target
  const found = await c.query<{ brand_id: string; payload: PostsPayload; visual_brand: VisualBrand }>(
    `SELECT r.brand_id,p.payload,r.payload#>'{basis,payload,understanding}' AS visual_brand FROM weekly_planning_runs r
    JOIN brands b ON b.id=r.brand_id JOIN weekly_post_batches p ON p.run_id=r.id
    WHERE r.id=$1 AND r.owner_user_id=$2 AND b.workspace_id=$3 AND r.status IN ('ready','approved')
    AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version)`, [t.runId, access.userId, access.workspaceId])
  const row = found.rows[0]; const post = row?.payload.outline?.posts[weeklyPostIndex(t.postKey)]
  if (!row || !post || !["image", "carousel", "story"].includes(post.format) || !Number.isInteger(t.slot) || t.slot < 0 || t.slot >= post.visual.frames.length || (input.brandId && row.brand_id !== input.brandId)) throw new VisualError("invalid_target", "ამ პოსტისთვის გამოსახულების შექმნა ვერ მოხერხდა. განაახლეთ გვერდი.", 409)
  if (needsClientOriginal(post, row.visual_brand)) throw new VisualError("original_required", ORIGINAL_REQUIRED, 409)
  return row.brand_id
}

function pilotLimit(value: string | undefined, fallback: number, maximum: number) {
  return value && /^[1-9]\d{0,4}$/.test(value) && Number(value) <= maximum ? Number(value) : fallback
}

// Test cards can refill a wallet without funding the actual provider bill.
// Serialize admissions across instances only through the INSERT and COMMIT.
// Count all new attempts, including failures, independently of credit refunds.
export async function checkPilotLimits(c: PoolClient, workspaceId: string) {
  if (process.env.BILLING_MODE !== "flitt-sandbox" || process.env.NODE_ENV !== "production") return
  const local = pilotLimit(process.env.UNDA_VISUAL_PILOT_WORKSPACE_24H, 30, 1000)
  const global = pilotLimit(process.env.UNDA_VISUAL_PILOT_GLOBAL_24H, 90, 10000)
  const parallel = pilotLimit(process.env.UNDA_VISUAL_PILOT_PENDING, 3, 20)
  // Use a separate statement after acquiring the lock to see the prior commit.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('UNDA:pilot:visuals',0))")
  const { rows: [usage] } = await c.query<{ pending: number; local: number; total: number }>(`
    SELECT (SELECT count(*)::int FROM visual_generations WHERE workspace_id=$1 AND status='pending') AS pending,
      count(*) FILTER (WHERE workspace_id=$1)::int AS local, count(*)::int AS total
    FROM visual_generations WHERE created_at > statement_timestamp() - interval '24 hours'`, [workspaceId])
  if (usage!.local >= local) throw new VisualError("pilot_workspace_limit",
    `ბოლო 24 საათში ამ სამუშაო სივრცეში ვიზუალის შექმნის ${local} ცდა უკვე გამოიყენე. მოგვიანებით სცადე. კრედიტი არ ჩამოგეჭრა.`, 429)
  if (usage!.total >= global) throw new VisualError("pilot_global_limit",
    "სატესტო სერვისის 24-საათიანი ლიმიტი ამოიწურა. მოგვიანებით სცადე. კრედიტი არ ჩამოგეჭრა.", 429)
  if (usage!.pending >= parallel) throw new VisualError("pilot_pending_limit",
    `ერთდროულად მაქსიმუმ ${parallel} ვიზუალის შექმნა შეგიძლია. დაელოდე მიმდინარე გენერაციის დასრულებას. კრედიტი არ ჩამოგეჭრა.`, 429)
}

export async function createPendingVisualGeneration(pool: Pool, access: WorkspaceAccess, input: VisualInput, policy: VisualPolicy) {
  const project = input.project?.trim() || undefined
  const fingerprint = createHash("sha256").update(JSON.stringify({ prompt: input.prompt, brandId: input.brandId, aspectRatio: input.aspectRatio, requestKind: input.requestKind, target: input.target, project })).digest("hex")
  const c = await pool.connect()
  try {
    await c.query("BEGIN"); await lockVisualWorkspace(c, access)
    const prior = await c.query<Row>("SELECT g.*,a.width,a.height FROM visual_generations g LEFT JOIN visual_assets a ON a.generation_id=g.id WHERE g.workspace_id=$1 AND g.request_id=$2", [access.workspaceId, input.requestId])
    if (prior.rows[0]) {
      if (prior.rows[0].request_fingerprint !== fingerprint) throw new VisualError("idempotency_conflict", "ეს მოთხოვნა უკვე გამოყენებულია სხვა აღწერისთვის.", 409)
      await c.query("COMMIT"); return projection(prior.rows[0])
    }
    const brandId = await validateTarget(c, access, input)
    await seedDemoCreditsIfNeeded(c, access, policy)
    const wallet = await lockedVisualWallet(c, access)
    if (!wallet.period && process.env.BILLING_MODE === "flitt-sandbox") throw new VisualError("subscription_required", "გამოწერა არ არის აქტიური.", 402)
    if (!wallet.next || wallet.availableCredits < creditCostForSuccessfulGeneration()) throw new VisualError("no_credits", "თავისუფალი კრედიტები ამოიწურა.", 402)
    await checkPilotLimits(c, access.workspaceId)
    const row = await c.query<Row>(`INSERT INTO visual_generations(id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,aspect_ratio,request_kind,target,status,credit_fund,allowance_start,sandbox_order,created_at,metadata)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12,$13,$14,statement_timestamp(),$15::jsonb) RETURNING *`,
    [randomUUID(), access.workspaceId, brandId, input.requestId, fingerprint, input.prompt, policy.model, policy.quality, input.aspectRatio, input.requestKind, input.target ? JSON.stringify(input.target) : null, wallet.next.fund, wallet.next.allowance_start, wallet.period?.sandboxOrder ?? false, JSON.stringify({ project })])
    await c.query("COMMIT"); return projection(row.rows[0]!)
  } catch (e) { await c.query("ROLLBACK"); throw e } finally { c.release() }
}

export async function listVisualGenerationsForWorkspace(pool: Pool, access: WorkspaceAccess, filter: { id?: string; runId?: string; brandId?: string } = {}) {
  const r = await pool.query<Row>(`SELECT g.*,a.width,a.height FROM visual_generations g
    JOIN workspaces w ON w.id=g.workspace_id LEFT JOIN visual_assets a ON a.generation_id=g.id
    WHERE w.id=$1 AND w.owner_user_id=$2 AND NOT (g.metadata ? 'orderId') AND ($3::uuid IS NULL OR g.id=$3)
      AND ($4::text IS NULL OR g.target->>'runId'=$4)
      AND ($5::text IS NULL OR g.brand_id=$5)
    ORDER BY g.created_at DESC,g.id DESC LIMIT 50`,
    [access.workspaceId, access.userId, filter.id ?? null, filter.runId ?? null, filter.brandId ?? null])
  return r.rows.map(projection)
}
export async function readVisualAsset(pool: Pool, access: WorkspaceAccess, id: string) {
  const r = await pool.query<{ content: Buffer; width: number; height: number }>(`SELECT a.* FROM visual_assets a JOIN visual_generations g ON g.id=a.generation_id
    JOIN workspaces w ON w.id=g.workspace_id WHERE g.id=$1 AND w.id=$2 AND w.owner_user_id=$3 AND g.status='succeeded'`, [id, access.workspaceId, access.userId])
  return r.rows[0] ?? null
}

export async function claimVisualGeneration(pool: Pool, id: string) {
  const r = await pool.query<Row & { owner_user_id: string; metadata:{overlay?:{heading:string;body:string}} }>(`UPDATE visual_generations g SET started_at=now(),lease_token=$2,
    lease_until=now()+($3 * interval '1 second') FROM workspaces w
    WHERE g.id=$1 AND g.workspace_id=w.id AND g.status='pending' AND g.started_at IS NULL
    RETURNING g.*,w.owner_user_id`, [id, randomUUID(), VISUAL_LEASE_SECONDS])
  const row = r.rows[0]
  return row ? { id: row.id, access: { workspaceId: row.workspace_id, userId: row.owner_user_id }, token: row.lease_token!, overlay:row.metadata?.overlay, prompt: row.prompt, model: row.model, quality: row.quality, aspectRatio: row.aspect_ratio } : null
}

export async function markVisualGenerationFailed(pool: Pool, id: string, token: string, message: string) {
  await pool.query("UPDATE visual_generations SET status='failed',error_message=$3,completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2 AND status='pending'", [id, token, message])
}

/** Bytes, success and the debit commit together. A repeated completion cannot double charge. */
export async function markVisualGenerationSucceeded(pool: Pool, access: WorkspaceAccess, id: string, token: string, image: GeneratedVisual) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN"); await lockVisualWorkspace(c, access)
    const row = await c.query<{credit_fund:string;allowance_start:Date|null}>("SELECT credit_fund,allowance_start FROM visual_generations WHERE id=$1 AND workspace_id=$2 AND lease_token=$3 AND status='pending' FOR UPDATE", [id, access.workspaceId, token])
    if (!row.rowCount) { await c.query("COMMIT"); return false }
    const before = await lockedVisualWallet(c,access)
    await c.query("INSERT INTO visual_assets(generation_id,content,width,height) VALUES($1,$2,$3,$4)", [id, image.content, image.width, image.height])
    // The usage trigger reads NEW.model. Preserve the requested alias as well.
    await c.query(`UPDATE visual_generations SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL,
      provider_request_id=$2,provider_asset_id=$3,provider_cost_usd=$4,
      model=coalesce(nullif(btrim($5::jsonb->>'returnedModel'),''),model),
      metadata=metadata || $5::jsonb || jsonb_build_object('requestedModel',model) WHERE id=$1`,
    [id, image.providerRequestId, image.providerAssetId, image.providerCostUsd, JSON.stringify(image.metadata)])
    const cost = creditCostForSuccessfulGeneration()
    const reservation = row.rows[0]!
    await c.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,generation_id,fund,allowance_start)
      VALUES($1,$2,$3,'generation_success',$4,$5,$6)`, [randomUUID(), access.workspaceId, -cost, id, reservation.credit_fund, reservation.allowance_start])
    // Only a settled debit in the current period can trigger a refill. Other
    // pending jobs, month-end expiry and failed calls must not trigger one.
    const period = before.period
    if (period && (reservation.credit_fund === "purchase" || reservation.credit_fund === "sandbox" ||
        reservation.allowance_start?.getTime() === period.start.getTime())) {
      await queueCreditTopUp(c, access, { generationId: id, before: before.settled, after: before.settled-cost,
        periodStart: period.start, periodEnd: period.end })
    }
    await c.query("COMMIT"); return true
  } catch (e) { await c.query("ROLLBACK"); throw e } finally { c.release() }
}

export async function expireVisualGenerations(pool: Pool) {
  // Never replay an ambiguous paid provider request after a process interruption.
  await pool.query(`UPDATE visual_generations SET status='failed',completed_at=now(),lease_token=NULL,lease_until=NULL,
    error_message='გენერაცია შეწყდა. კრედიტი არ ჩამოჭრილა; ახალი ცდის დაწყება შეგიძლიათ.'
    WHERE status='pending' AND (lease_until<now() OR (started_at IS NULL AND created_at<now()-interval '30 minutes'))`)
}
