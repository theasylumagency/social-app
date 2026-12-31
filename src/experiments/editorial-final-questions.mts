/** Operator-only backfill of the single completed draft, with no owner decisions. No worker, order, or publication path. */
import { readFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { Pool, type PoolClient } from "pg"
import { currentWeek } from "../application/dashboard/model"
import { reviewFinalQuestions } from "../application/weekly-planning/final-questions"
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

const week = "2026-12-28", version = 3
const mode = process.env.UNDA_QUESTIONS_CHECK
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
      AND b.status='ready' AND b.step='ready' AND b.lease_token IS NULL AND b.lease_until IS NULL
      AND b.approved_at IS NULL AND b.approved_by_user_id IS NULL AND b.error IS NULL AND r.error IS NULL
      AND b.payload->'studioReviewed'='true'::jsonb AND NOT (b.payload ? 'studioPause')
      AND jsonb_array_length(b.payload#>'{outline,posts}')=4
      AND NOT EXISTS (SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id
        AND n.week_start=r.week_start AND n.version>r.version)
      AND EXISTS (SELECT 1 FROM social_strategies s WHERE s.brand_id=r.brand_id AND s.owner_user_id=r.owner_user_id
        AND s.id::text=r.payload#>>'{socialStrategy,id}' AND s.status='approved' AND s.revision=4 AND s.payload#>>'{council,clarification,freshAssessment}'='true')
      AND NOT EXISTS (SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id
        AND e.kind IN ('editor-texts','studio-order','posts-approved','approved','weekly-editor'))
      AND EXISTS (SELECT 1 FROM weekly_planning_events f WHERE f.run_id=r.id AND f.kind='studio-outline')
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
    posts.runId === id && editorStage(run, posts) === "copy" && x.studioReviewed && !x.outlineOnly &&
    x.review && !x.reviewProgress && x.outlineFacts?.version===1 && !Object.keys(x.preparationEvidence ?? {}).length)
  requireState(x.outline?.posts.length===4 && Object.keys(x.copies).length===4)
  requireState(x.outline.posts.every((p,i)=>x.copies["p"+(i+1)]?.variants.length && p.creativeDirectionKey &&
    x.ideaBank?.filter(b=>b.key===p.creativeDirectionKey && b.brandId===brand).length===1))
}
function counts(run:PlanningRun, posts:PostsBatch) {
  // editingAllowed excludes assets. Use the same projection as the cabinet.
  const tasks = preparationView(run, posts.payload, [])
  requireState(!tasks.some(t => t.invalid || t.answer))
  const desk = editorPreparation(tasks, posts, run)
  return { questions: desk.requests.length, internal: desk.internalCount, tasks: tasks.length,
    brand: tasks.filter(t => t.owner === "brand").length, originals: tasks.filter(t => t.id.endsWith("-original")).length }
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
    const existing = await c.query(`SELECT kind FROM weekly_planning_events WHERE run_id=$1
      AND kind IN ('final-facts-snapshot','final-facts-reviewed')`, [id])
    const fresh = await hydrateOutlineRun(c, structuredClone(run))
    const before = counts(run, posts)
    Object.assign(report, { posts:4, approvals:0, copies:4, orders:0, reviewed:Number(!!posts.payload.finalQuestions),
      auditRows:existing.rowCount, ...before, other:posts.payload.ideaBank!.flatMap(b=>b.components.claims).filter(c=>c.type==="other").length,
      reviewBlocks:posts.payload.review!.issues.filter(e=>e.severity==="blocking").length,
      requested:posts.payload.outlineFacts!.decisions.filter(d=>d.disposition==="ask").length})
    if (mode === "c") {
      await c.query("COMMIT")
      return
    }
    requireState(!("finalQuestions" in posts.payload) && !existing.rowCount && before.brand===5)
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
    await reviewFinalQuestions(fresh, next.payload, reason)
    const {finalQuestions} = next.payload
    requireState(valid && finalQuestions && isDeepStrictEqual(next.payload, {...posts.payload,finalQuestions}))
    const after = counts(run, next)
    requireState(after.originals===before.originals && after.brand<=before.brand && after.tasks===before.tasks)
    stage = 5
    await c.query("BEGIN")
    await c.query("SET LOCAL lock_timeout = '4s'")
    await guard(c, scope, run, posts, true)
    requireState(isDeepStrictEqual(fresh, await hydrateOutlineRun(c, structuredClone(run))))
    stage = 6
    // Dedicated private event. Neither an editor message nor an approval receipt.
    const backup = await c.query(`INSERT INTO weekly_planning_events(run_id,kind,payload)
      SELECT run_id,'final-facts-snapshot',jsonb_build_object('previous', payload, 'at', updated_at)
      FROM weekly_post_batches WHERE run_id=$1 AND xmin::text=$2`, [id, scope.batch])
    requireState(backup.rowCount === 1)
    const saved = await c.query(`UPDATE weekly_post_batches SET payload=payload || $3::jsonb, updated_at=clock_timestamp()
      WHERE run_id=$1 AND xmin::text=$2 AND status='ready' AND step='ready' AND approved_at IS NULL
        AND lease_token IS NULL AND payload->'studioReviewed'='true'::jsonb
        AND NOT (payload ? 'finalQuestions') RETURNING payload`, [id, scope.batch, JSON.stringify({finalQuestions})])
    requireState(saved.rowCount === 1 && isDeepStrictEqual(saved.rows[0].payload, JSON.parse(JSON.stringify(next.payload))))
    const audit = { before, after, calls, valid, totalTokens, cachedInput }
    await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'final-facts-reviewed',$2::jsonb)",
      [id, JSON.stringify(audit)])
    await c.query("COMMIT")
    Object.assign(report, {reviewed:1, auditRows:2, calls, valid, totalTokens, cachedInput, questionsBefore:before.questions,
      internalBefore:before.internal, tasksBefore:before.tasks, brandBefore:before.brand, ...after})
  } catch (error) {
    await c.query("ROLLBACK")
    throw error
  } finally { c.release() }
}

async function main() {
  requireState(process.env.NODE_ENV === "production" && (mode === "c" || mode === "r") && process.getuid?.() !== 0)
  const config = JSON.parse(readFileSync(0, "utf8"))
  for (const key of ["UNDA_ACCESS_MODE","DATABASE_URL","BILLING_MODE","OPENAI_API_KEY","OPENAI_POST_PLANNER_MODEL","OPENAI_PLANNING_MODEL"]) {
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

main().catch((e:unknown)=>{
  const err = e as { code?:string; message?:string; stack?:string }
  if (/^[0-9]{5}$/.test(err.code??"")) report.sql=Number(err.code)
  const line = err.stack?.split("\n").find(row=>row.includes("[eval]") || row.includes("editorial-final-questions"))
  report.line=Number(line?.match(/:(\d+):\d+/)?.[1]??0)
  report.guard=Number(err.message==="Check stopped")
  // Never echo private data, error messages, provider responses, or identifiers.
  report.failedStage = stage
  process.exitCode = 1
}).finally(()=>process.stdout.write(JSON.stringify(report)))
