/** Operator-only backfill of a single existing outline. No worker, order, or publication path. */
import { readFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { Pool, type PoolClient } from "pg"
import { currentWeek } from "../application/dashboard/model"
import { outlineSources, reviewOutlineFacts } from "../application/weekly-planning/outline-facts"
import { preparationView } from "../application/weekly-planning/preparation"
import type { PlanningRun } from "../blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../blueprints/social/weekly-planning/posts"
import { createBrandReasoner } from "../infrastructure/models/brand-reasoning"
import { teamModel } from "../infrastructure/models/runtime-policy"
import { requireChannelStudy } from "../infrastructure/postgres/channel-study"
import { editingAllowed } from "../infrastructure/postgres/editor-recheck"
import { assertEditorSettled, editorStage } from "../infrastructure/postgres/editor-threads"
import { hydrateOutlineRun } from "../infrastructure/postgres/outline-sources"
import { studioProfile, withinStudio } from "../infrastructure/postgres/studio-access"
import { readPlanningRun, recordPlanningModelRun } from "../infrastructure/postgres/weekly-planning-store"
import { readWeeklyPosts } from "../infrastructure/postgres/weekly-posts-store"
import { editorPreparation } from "../lib/brand/editor-preparation"

const week = "2026-12-28", version = 2
const mode = process.env.UNDA_OUTLINE_CHECK
const report: Record<string, number> = {}
let stage = 0
function requireState(ok: unknown): asserts ok {
  if (!ok) throw Error("Check stopped")
}

// Reject ambiguity before filtering on eligibility. A different matching account
// must never become the target merely because the original draft was approved.
const target = `FROM weekly_planning_runs r JOIN brand_profiles p ON p.brand_id=r.brand_id
  WHERE lower(p.website) IN ('https://rodo.ge/','https://rodo.ge','rodo.ge') AND NOT p.archived
    AND r.week_start=$1::date AND r.version=$2`
type Scope = {id:string; owner:string; brand:string; plan:string; batch:string; events:string[]}
async function selectScope(db: Pool | PoolClient, lock: boolean) {
  const result = await db.query<Scope>(`SELECT r.id,r.owner_user_id AS owner,r.brand_id AS brand,
    r.xmin::text AS plan,b.xmin::text AS batch,
    ARRAY(SELECT e.id::text||'/'||e.xmin::text FROM weekly_planning_events e WHERE e.run_id=r.id ORDER BY e.id) AS events
    FROM weekly_planning_runs r JOIN brand_profiles p ON p.brand_id=r.brand_id
    JOIN weekly_post_batches b ON b.run_id=r.id
    WHERE (SELECT count(*) ${target})=1 AND r.id IN (SELECT r.id ${target})
      AND r.status='ready' AND r.step='ready' AND r.lease_token IS NULL AND r.lease_until IS NULL
      AND b.status='queued' AND b.step='writing' AND b.lease_token IS NULL AND b.lease_until IS NULL
      AND b.approved_at IS NULL AND b.approved_by_user_id IS NULL AND b.error IS NULL AND r.error IS NULL
      AND b.payload->'copies'='{}'::jsonb AND b.payload->'studioPause'='true'::jsonb
      AND jsonb_array_length(b.payload#>'{outline,posts}')=5
      AND NOT EXISTS (SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id
        AND n.week_start=r.week_start AND n.version>r.version)
      AND EXISTS (SELECT 1 FROM social_strategies s WHERE s.brand_id=r.brand_id AND s.owner_user_id=r.owner_user_id
        AND s.id::text=r.payload#>>'{socialStrategy,id}' AND s.status='approved')
      AND NOT EXISTS (SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id
        AND e.kind IN ('editor-texts','studio-outline','posts-approved','approved'))
      AND EXISTS (SELECT 1 FROM weekly_planning_events f JOIN weekly_planning_runs old
        ON old.id::text=f.payload#>>'{replanFrom,id}' JOIN weekly_planning_events o ON o.run_id=old.id
        WHERE f.run_id=r.id AND f.kind='studio-start' AND old.brand_id=r.brand_id AND old.week_start=r.week_start
        AND old.owner_user_id=r.owner_user_id AND old.version=1 AND o.kind='studio-order' AND o.payload->>'state'='done')
      AND ${editingAllowed} ${lock ? "FOR UPDATE OF r,b,p" : ""}`, [week, version])
  requireState(result.rowCount === 1 && currentWeek() === week)
  return result.rows[0]!
}

async function guard(c:PoolClient, scope:Scope, run:PlanningRun, posts:PostsBatch, lock:boolean) {
  const {owner, brand, id} = scope
  if (lock) {
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["brand-confirm:"+brand])
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["weekly-plan:"+brand+":"+week])
  }
  requireState(isDeepStrictEqual(scope, await selectScope(c, lock)))
  requireState(await studioProfile(c, owner, brand))
  await assertEditorSettled(c, id)
  const live = await requireChannelStudy(c, owner, brand, run.payload.socialStrategy)
  requireState(live.basis.sessionId === run.payload.basis.sessionId && live.basis.revision === run.payload.basis.revision)
  const x = posts.payload
  requireState(run.id === id && run.ownerId === owner && run.brandId === brand && run.week === week && run.version === version &&
    posts.runId === id && editorStage(run, posts) === "outline" && !x.studioReviewed && !x.outlineOnly &&
    !x.review && !x.repairDrafts && !Object.keys(x.preparationEvidence ?? {}).length)
  const keys = x.outline?.posts.map(p => p.creativeDirectionKey) ?? []
  requireState(keys.length === 5 && new Set(keys).size === 5 && keys.every(k => k && x.editorial?.selections?.[k]
    && x.ideaBank?.filter(b => b.key === k && b.brandId === brand).length === 1))
}

function counts(run:PlanningRun, posts:PostsBatch) {
  // editingAllowed excludes assets. Use the same projection as the cabinet.
  const tasks = preparationView(run, posts.payload, [])
  requireState(!tasks.some(t => t.invalid || t.answer))
  const desk = editorPreparation(tasks, posts, run)
  return { questions: desk.requests.length, internal: desk.internalCount, tasks: tasks.length,
    brand: tasks.filter(t => t.owner === "brand").length, originals: tasks.filter(t => t.id.endsWith("-original")).length }
}
function decisions(posts:PostsBatch) {
  const rows = posts.payload.outlineFacts?.decisions ?? []
  const other = rows.filter(d => posts.payload.ideaBank?.find(b => b.key === d.key)
    ?.components.claims.some(claim => claim.id === d.claimId && claim.type === "other"))
  return { decisions:rows.length, verified:rows.filter(d => d.disposition === "verified").length,
    dossierRefs:rows.filter(d => d.disposition === "verified" && d.ref).length,
    internalDecisions:rows.filter(d => d.disposition === "internal").length,
    ask:rows.filter(d => d.disposition === "ask").length, omit:rows.filter(d => d.disposition === "omit").length,
    other:other.length, otherVerified:other.filter(d => d.disposition === "verified").length,
    otherInternal:other.filter(d => d.disposition === "internal").length,
    otherAsk:other.filter(d => d.disposition === "ask").length, otherOmit:other.filter(d => d.disposition === "omit").length }
}

const tokenCount = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0

async function check(pool:Pool, scope:Scope) {
  stage = 2
  const {id, owner} = scope
  const run = await readPlanningRun(pool, owner, id)
  const posts = await readWeeklyPosts(pool, owner, id)
  requireState(run && posts)
  const c = await pool.connect()
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    await guard(c, scope, run, posts, false)
    stage = 3
    const existing = await c.query(`SELECT kind, CASE WHEN kind='outline-facts-reviewed' THEN payload END AS audit
      FROM weekly_planning_events WHERE run_id=$1
      AND kind IN ('outline-facts-snapshot','outline-facts-reviewed')`, [id])
    const fresh = await hydrateOutlineRun(c, structuredClone(run))
    const excerpts = outlineSources(fresh, posts.payload, new Date().toISOString()).length
    const before = counts(run, posts)
    Object.assign(report, {posts:5, paused:1, orders:0, copies:0, approvals:0, reviewed:Number(!!posts.payload.outlineFacts),
      auditRows:existing.rowCount, excerpts, ...before, ...decisions(posts)})
    if (mode === "c") {
      const prior = existing.rows.find(row => row.audit)?.audit
      if (prior) Object.assign(report, {calls:prior.calls, valid:prior.valid, totalTokens:prior.totalTokens,
        cachedInput:prior.cachedInput, questionsBefore:prior.before.questions, internalBefore:prior.before.internal,
        tasksBefore:prior.before.tasks, brandBefore:prior.before.brand})
      await c.query("COMMIT")
      return
    }
    requireState(!("outlineFacts" in posts.payload) && !existing.rowCount)
    await c.query("COMMIT")

    // No row or advisory locks during model I/O. Preserve normal cost accounting
    // even if an owner edit subsequently makes this result inapplicable.
    stage = 4
    const next = structuredClone(posts)
    let calls = 0, valid = 0, totalTokens = 0, cachedInput = 0
    const reason = createBrandReasoner(async entry => {
      await recordPlanningModelRun(pool, id, entry)
      calls++
      if (!entry.validationErrors.length) valid++
      const usage = entry.usage as {total_tokens?:number;input_tokens?:number;output_tokens?:number;
        input_tokens_details?:{cached_tokens?:number}} | undefined
      totalTokens += tokenCount(usage?.total_tokens) || tokenCount(usage?.input_tokens) + tokenCount(usage?.output_tokens)
      cachedInput += tokenCount(usage?.input_tokens_details?.cached_tokens)
    }, teamModel("brief"))
    await reviewOutlineFacts(fresh, next.payload, reason)
    const {outlineFacts, ideaBank} = next.payload
    requireState(valid && outlineFacts?.version === 1 && ideaBank && outlineFacts.decisions.length &&
      isDeepStrictEqual(next.payload, {...posts.payload, outlineFacts, ideaBank}))
    const summary = decisions(next)
    const originalBank = posts.payload.ideaBank
    requireState(summary.dossierRefs === summary.verified && originalBank && originalBank.length === ideaBank.length)
    for (const [i, row] of ideaBank.entries()) {
      const original = originalBank[i]!
      if (isDeepStrictEqual(original, row)) continue
      requireState(row.id === original.id && row.key === original.key && row.brandId === run.brandId &&
        row.raw === original.raw && outlineFacts.decisions.some(d => d.key === row.key && d.disposition === "verified" && d.ref))
    }
    const after = counts(run, next)
    stage = 5
    await c.query("BEGIN")
    await c.query("SET LOCAL lock_timeout = '4s'")
    await guard(c, scope, run, posts, true)
    requireState(isDeepStrictEqual(fresh, await hydrateOutlineRun(c, structuredClone(run))))
    stage = 6
    // Dedicated private event. Neither an editor message nor an approval receipt.
    const backup = await c.query(`INSERT INTO weekly_planning_events(run_id,kind,payload)
      SELECT run_id,'outline-facts-snapshot',jsonb_build_object('previous', payload, 'at', updated_at)
      FROM weekly_post_batches WHERE run_id=$1 AND xmin::text=$2`, [id, scope.batch])
    requireState(backup.rowCount === 1)
    const saved = await c.query(`UPDATE weekly_post_batches SET payload=payload || $3::jsonb, updated_at=clock_timestamp()
      WHERE run_id=$1 AND xmin::text=$2 AND status='queued' AND step='writing' AND approved_at IS NULL
        AND lease_token IS NULL AND payload->'studioPause'='true'::jsonb AND payload->'copies'='{}'::jsonb
        AND NOT (payload ? 'outlineFacts') RETURNING payload`, [id, scope.batch, JSON.stringify({outlineFacts, ideaBank})])
    requireState(saved.rowCount === 1 && isDeepStrictEqual(saved.rows[0].payload, JSON.parse(JSON.stringify(next.payload))))
    const audit = { before, after, ...summary, excerpts, calls, valid, totalTokens, cachedInput }
    await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'outline-facts-reviewed',$2::jsonb)",
      [id, JSON.stringify(audit)])
    await c.query("COMMIT")
    Object.assign(report, {reviewed:1, auditRows:2, calls, valid, totalTokens, cachedInput, questionsBefore:before.questions,
      internalBefore:before.internal, tasksBefore:before.tasks, brandBefore:before.brand, ...after, ...summary})
  } catch (error) {
    await c.query("ROLLBACK")
    throw error
  } finally { c.release() }
}

async function main() {
  requireState(process.env.NODE_ENV === "production" && (mode === "c" || mode === "r") && process.getuid?.() !== 0)
  const config = JSON.parse(readFileSync(0, "utf8"))
  for (const key of ["DATABASE_URL","BILLING_MODE","OPENAI_API_KEY","OPENAI_POST_PLANNER_MODEL","OPENAI_PLANNING_MODEL"]) {
    if (typeof config[key] === "string") process.env[key] = config[key]
  }
  requireState(config.DATABASE_URL && (mode === "c" || config.OPENAI_API_KEY))
  const pool = new Pool({connectionString:config.DATABASE_URL, max:2, connectionTimeoutMillis:10000,
    options:"-c statement_timeout=15000" + (mode === "c" ? " -c default_transaction_read_only=on" : "")})
  try {
    stage = 1
    const scope = await selectScope(pool, false)
    await withinStudio(scope.owner, scope.brand, () => check(pool, scope))
  } finally { await pool.end() }
}

try { await main() } catch {
  // Never echo private data, error messages, provider responses, or identifiers.
  report.failedStage = stage
  process.exitCode = 1
}
process.stdout.write(JSON.stringify(report))
