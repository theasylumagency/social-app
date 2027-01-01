import { assertEditorSettled } from "./editor-threads"
import { validWeeklyChannels, validChannelLease } from "./channel-study"
import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import { reopenHeldConcepts } from "../../application/weekly-planning/team"
import { markedGenerated, needsClientOriginal, ORIGINAL_REQUIRED, type VisualBrand } from "../../blueprints/social/weekly-planning/visual-source"
import { draftOperation, freeGrant, studioBrand } from "./studio-access"
import { OPERATOR_LEASE_MS } from "../models/runtime-policy"
import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { emptyPosts, type PostsBatch, type PostsPayload, type PostAsset } from "../../blueprints/social/weekly-planning/posts"

const access = "r.owner_user_id=$1 AND EXISTS(SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=r.brand_id AND w.owner_user_id=$1)"
type Row = { run_id: string; status: PostsBatch["status"]; step: PostsBatch["step"]; payload: PostsPayload; error: string | null; lease_until: Date | null; approved_at: Date | null; approved_by_user_id: string | null; updated_at: Date }
const fromRow = (r: Row): PostsBatch => ({ runId: r.run_id, status: r.status, step: r.step, payload: r.payload, error: r.error, leaseUntil: r.lease_until?.toISOString() ?? null, approvedAt: r.approved_at?.toISOString() ?? null, approvedByUserId: r.approved_by_user_id, updatedAt: r.updated_at.toISOString() })
export async function readWeeklyPosts(pool: Pool | PoolClient, ownerId: string, runId: string): Promise<PostsBatch | null> {
  const rows = await pool.query<Row>(`SELECT p.* FROM weekly_post_batches p JOIN weekly_planning_runs r ON r.id=p.run_id WHERE ${access} AND r.id=$2`, [ownerId, runId])
  return rows.rows[0] ? fromRow(rows.rows[0]) : null
}
export async function beginWeeklyPosts(pool: Pool, ownerId: string, runId: string, version: number, retry: boolean | { heldAt: string } = false) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    const r = await c.query(`SELECT r.id FROM weekly_planning_runs r WHERE ${access} AND ${draftOperation(ownerId).sql} AND r.id=$2 AND r.version=$3 AND r.status IN ('ready','approved') AND NOT EXISTS(SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-order') AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version) FOR UPDATE`, [ownerId, runId, version, ...draftOperation(ownerId).params])
    if (!r.rowCount) throw Error("მხოლოდ მიმდინარე დასრულებული გეგმის პოსტების მომზადებაა შესაძლებელი.")
    if (!await validWeeklyChannels(c,ownerId,runId)) throw Error("მიერთებული არხები შეიცვალა. განაახლეთ სტრატეგია.")
    await assertEditorSettled(c,runId)
    if (typeof retry !== "object") await c.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES($1,'queued','outline',$2::jsonb) ON CONFLICT(run_id) DO NOTHING", [runId, JSON.stringify({...emptyPosts(),...(studioBrand()&&!freeGrant()?{studioReview:true}:{})})])
    if (studioBrand() && !freeGrant() && !retry) {
      // Reuse the durable F1 outline, including all receipts and conditions.
      await c.query(`UPDATE weekly_post_batches SET status='queued', step='writing',
        payload=payload-'outlineOnly',updated_at=now() WHERE run_id=$1 AND status='ready'
        AND payload->>'outlineOnly'='true' AND step='writing' AND approved_at IS NULL`,[runId])
    }
    if (retry) {
      const attempts = await c.query<{ n: number }>("SELECT count(*)::int n FROM weekly_planning_events WHERE run_id=$1 AND kind='posts-retried' AND created_at>now()-interval '1 hour'", [runId])
      if (attempts.rows[0]!.n >= 5) throw Error("ხელახლა ცდის ლიმიტი ამოიწურა. ცოტა ხანში გააგრძელეთ.")
      if (typeof retry === "object") {
        const locked = await c.query<Row>(`SELECT * FROM weekly_post_batches WHERE run_id=$1 AND status='ready'
          AND step='ready' AND approved_at IS NULL FOR UPDATE`, [runId])
        const current = locked.rows[0]
        if (!current || current.updated_at.toISOString() !== retry.heldAt || freeGrant())
          throw Error("კვირის ჩანაწერი შეიცვალა. განაახლეთ გვერდი.")
        const keys = current.payload.heldConcepts?.map(h => h.key)
        reopenHeldConcepts(current.payload)
        await c.query(`UPDATE weekly_post_batches SET status='queued', step='outline', payload=$2::jsonb, error=NULL,
          lease_token=NULL, lease_until=NULL, updated_at=now() WHERE run_id=$1`, [runId, JSON.stringify(current.payload)])
        await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'posts-retried',$2::jsonb)",
          [runId, JSON.stringify({ heldKeys: keys })])
      } else {
        const updated = await c.query("UPDATE weekly_post_batches SET status='queued',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE run_id=$1 AND status='failed' RETURNING run_id", [runId])
        if (updated.rowCount) await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'posts-retried','{}')", [runId])
      }
    }
    await c.query("COMMIT")
  } catch (e) { await c.query("ROLLBACK"); throw e } finally { c.release() }
}
export async function claimWeeklyPosts(pool: Pool, ownerId: string, runId: string) {
  if (!await validWeeklyChannels(pool,ownerId,runId)) return null
  const token = randomUUID()
  const rows = await pool.query<Row>(`UPDATE weekly_post_batches p SET status='running',lease_token=$3,lease_until=now()+interval '${OPERATOR_LEASE_MS} milliseconds',updated_at=now() FROM weekly_planning_runs r WHERE r.id=p.run_id AND ${access} AND ${draftOperation(ownerId).sql} AND r.id=$2 AND r.status IN ('ready','approved') AND NOT EXISTS(SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-order') AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version) AND EXISTS(SELECT 1 FROM auth_user u WHERE u.id=$1 AND u."emailVerified"=true) AND p.payload->>'studioPause' IS DISTINCT FROM 'true' AND (p.status='queued' OR (p.status='running' AND p.lease_until<now())) RETURNING p.*`, [ownerId, runId, token, ...draftOperation(ownerId).params])
  return rows.rows[0] ? { batch: fromRow(rows.rows[0]), token } : null
}
export async function saveWeeklyPosts(pool: Pool, runId: string, token: string, payload: PostsPayload, step: PostsBatch["step"]) {
  const channels = [
    ...(payload.outline?.posts.flatMap(post => post.channels.map(item => item.channel)) ?? []),
    ...(payload.channelPlan?.channels?.filter(row => row.count > 0).map(row => row.channel) ?? []),
  ]
  if (!await validChannelLease(pool,runId,token,channels)) return false
  if (payload.studioReview && !payload.studioReviewed && step==="writing" && payload.outline && !payload.outlineOnly) payload.studioPause=true
  const r = await pool.query("UPDATE weekly_post_batches SET payload=$3::jsonb,step=$4,status=$5,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=now() WHERE run_id=$1 AND lease_token=$2 RETURNING run_id", [runId, token, JSON.stringify(payload), step, step === "ready" || payload.outlineOnly ? "ready" : "queued"])
  return !!r.rowCount
}
/** Durable writes for independent roles. Reject late replies and duplicate keys. */
export async function saveTeamRecord(pool: Pool, runId: string, token: string, key: string, value: unknown) {
  const r = await pool.query(`UPDATE weekly_post_batches SET
    payload=jsonb_set(payload,ARRAY['team','records',$3::text],$4::jsonb),updated_at=now()
    WHERE run_id=$1 AND lease_token=$2 AND status='running' AND step='outline'
      AND jsonb_typeof(payload#>'{team,records}')='object'
      AND NOT ((payload#>'{team,records}') ? $3::text) RETURNING run_id`,
    [runId, token, key, JSON.stringify(value)])
  return !!r.rowCount
}
/** Save each completed sibling immediately. A failed sibling never erases paid work. */
export async function saveSituationIdeas(pool: Pool, runId: string, token: string, index: number, ideas: string[] | import("../../blueprints/social/creative/f1").Pitch[] | string) {
  const field = typeof ideas === "string" ? "reflections" : "results"
  const r = await pool.query(`UPDATE weekly_post_batches SET
    payload=jsonb_set(payload,ARRAY['situationWork',$5::text,$3::text],$4::jsonb),updated_at=now()
    WHERE run_id=$1 AND lease_token=$2 AND status='running' AND step='outline'
      AND jsonb_typeof(payload#>ARRAY['situationWork',$5::text])='object'
      AND NOT ((payload#>ARRAY['situationWork',$5::text]) ? $3::text) RETURNING run_id`,
    [runId, token, String(index), JSON.stringify(ideas), field])
  return !!r.rowCount
}
export async function savePostCopy(pool: Pool, runId: string, token: string, key: string, copy: unknown) {
  if (!await validChannelLease(pool,runId,token,[])) return false
  const r = await pool.query("UPDATE weekly_post_batches SET payload=jsonb_set(payload,ARRAY['copies',$3],$4::jsonb),updated_at=now() WHERE run_id=$1 AND lease_token=$2 RETURNING run_id", [runId, token, key, JSON.stringify(copy)])
  return !!r.rowCount
}
export async function failWeeklyPosts(pool: Pool, runId: string, token: string) {
  await pool.query("UPDATE weekly_post_batches SET status='failed',error=$3,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE run_id=$1 AND lease_token=$2", [runId, token, "პოსტების მომზადება დროებით შეწყდა. დასრულებული ტექსტები შენახულია; ხელახლა ცდა აქედან გაგრძელდება."])
}
export async function listPostAssets(pool: Pool | PoolClient, ownerId: string, runId: string): Promise<PostAsset[]> {
  const r = await pool.query<{ id: string; post_key: string; slot: number; width: number; height: number; name: string }>(`SELECT a.id,a.post_key,a.slot,a.width,a.height,a.name FROM weekly_post_assets a JOIN weekly_planning_runs r ON r.id=a.run_id WHERE ${access} AND r.id=$2 ORDER BY a.post_key,a.slot`, [ownerId, runId])
  return r.rows.map((a) => ({ id: a.id, postKey: a.post_key, slot: a.slot, width: a.width, height: a.height, name: a.name }))
}
export async function readPostAsset(pool: Pool, ownerId: string, id: string) {
  const r = await pool.query<{ content: Buffer }>(`SELECT a.content FROM weekly_post_assets a JOIN weekly_planning_runs r ON r.id=a.run_id WHERE ${access} AND a.id=$2`, [ownerId, id])
  return r.rows[0]?.content ?? null
}
export async function mutatePostAsset(pool: Pool, ownerId: string, runId: string, key: string, slot: number, upload: { content: Buffer; width: number; height: number; name: string; origin?: "generated"; generationId?: string } | null) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`weekly-assets:${ownerId}`])
    const found = await c.query<{ payload: PostsPayload; visual_brand: VisualBrand }>(
      `SELECT p.payload,r.payload#>'{basis,payload,understanding}' AS visual_brand FROM weekly_post_batches p JOIN weekly_planning_runs r ON r.id=p.run_id WHERE ${access} AND r.id=$2 AND r.status IN ('ready','approved') AND NOT EXISTS(SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-order') AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version) FOR UPDATE OF p,r`, [ownerId, runId])
    const post = found.rows[0]?.payload.outline?.posts[weeklyPostIndex(key)]
    if (!post || !Number.isInteger(slot) || slot < 0 || slot >= post.visual.frames.length || !["image", "carousel", "story"].includes(post.format)) throw Error("ამ პოსტისთვის გამოსახულების ატვირთვა ვერ მოხერხდა. განაახლეთ გვერდი.")
    if (upload) {
      // Use trusted attach provenance under lock, even for a generation made elsewhere.
      if ((upload.origin === "generated" || markedGenerated(upload)) && needsClientOriginal(post, found.rows[0]?.visual_brand))
        throw Error(ORIGINAL_REQUIRED)
      const bytes = await c.query<{ total: string }>("SELECT coalesce(sum(octet_length(a.content)),0)::text total FROM weekly_post_assets a JOIN weekly_planning_runs r ON r.id=a.run_id WHERE r.owner_user_id=$1 AND NOT(a.run_id=$2 AND a.post_key=$3 AND a.slot=$4)", [ownerId, runId, key, slot])
      if (Number(bytes.rows[0]!.total) + upload.content.length > 100 * 1024 * 1024) throw Error("გამოსახულებების საცავი შეივსო. ჯერ წაშალეთ გამოუყენებელი ფაილები.")
      await c.query("INSERT INTO weekly_post_assets(id,run_id,post_key,slot,name,width,height,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(run_id,post_key,slot) DO UPDATE SET id=excluded.id,name=excluded.name,width=excluded.width,height=excluded.height,content=excluded.content,created_at=now()", [randomUUID(), runId, key, slot, upload.name, upload.width, upload.height, upload.content])
      // Track the first committed attachment, not the number of slots or shares.
      // Trusted generationId only comes from the authenticated attachment route.
      if (upload.origin === "generated" && upload.generationId) {
        await c.query(`UPDATE visual_generations g SET metadata=g.metadata ||
            jsonb_build_object('firstAttachedAt',now(),'firstAttachedBrandId',r.brand_id)
          FROM workspaces w, weekly_planning_runs r
          WHERE g.id=$1 AND g.workspace_id=w.id AND w.owner_user_id=$2 AND r.owner_user_id=$2 AND r.id=$3
            AND g.status='succeeded' AND NOT (g.metadata ? 'firstAttachedAt')`,
          [upload.generationId, ownerId, runId])
      }
    } else await c.query("DELETE FROM weekly_post_assets WHERE run_id=$1 AND post_key=$2 AND slot=$3", [runId, key, slot])
    await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,$2,$3::jsonb)", [runId, upload ? "post-image-uploaded" : "post-image-removed", JSON.stringify({ postKey: key, slot, ownerId, generationId: upload?.generationId })])
    await c.query("COMMIT")
  } catch (e) { await c.query("ROLLBACK"); throw e } finally { c.release() }
}

/** Read only earlier versions for the same authorized brand. Recalled text is never a source of facts. */
export async function priorBank(pool: Pool, ownerId: string, brandId: string, runId: string, priorWeeksOnly=false) {
  const rows = await pool.query<{bank: NonNullable<PostsPayload["ideaBank"]>; selected: string[] | null}>(`
    SELECT p.payload->'ideaBank' bank, ARRAY(SELECT post->>'creativeDirectionKey'
      FROM jsonb_array_elements(p.payload#>'{outline,posts}') post WHERE post->>'creativeDirectionKey' IS NOT NULL) selected
    FROM weekly_planning_runs r JOIN weekly_post_batches p ON p.run_id=r.id
    JOIN weekly_planning_runs cur ON cur.id=$3 AND cur.brand_id=r.brand_id AND cur.owner_user_id=r.owner_user_id
      AND NOT EXISTS (SELECT 1 FROM brand_discovery_events e
        WHERE e.session_id::text=cur.payload#>>'{basis,sessionId}' AND e.kind='studio-fresh'
          AND r.created_at<e.created_at)
    WHERE ${access} AND r.brand_id=$2 AND (r.week_start,r.version)<(cur.week_start,cur.version)
    AND (NOT $4::boolean OR (r.week_start<cur.week_start AND r.status IN ('approved','ready') AND p.status='ready'))
    AND jsonb_typeof(p.payload->'ideaBank')='array'
    ORDER BY r.week_start DESC, r.version DESC`,[ownerId, brandId, runId,priorWeeksOnly])
  return {
    history:rows.rows.flatMap(r=>r.bank),
    usedIds:rows.rows.flatMap(r=>r.bank.filter(b=>r.selected?.includes(b.key)).map(b=>b.id)),
  }
}

/** Saved unused concepts belong to this owner and brand. A new attempt for
 * the same week must not be primed by abandoned or superseded attempts. */
export async function priorEditorialIdeas(pool:Pool,ownerId:string,brandId:string,runId:string) {
  const result=await pool.query<{ideas:unknown[]; week:string}>(`SELECT DISTINCT ON (r.week_start)
      r.week_start::text AS week, p.payload#>'{editorial,reserve}' AS ideas
    FROM weekly_planning_runs r JOIN weekly_post_batches p ON p.run_id=r.id
    JOIN weekly_planning_runs cur ON cur.id=$3 AND cur.brand_id=r.brand_id AND cur.owner_user_id=r.owner_user_id
      AND NOT EXISTS (SELECT 1 FROM brand_discovery_events e
        WHERE e.session_id::text=cur.payload#>>'{basis,sessionId}' AND e.kind='studio-fresh'
          AND r.created_at<e.created_at)
    WHERE ${access} AND r.brand_id=$2 AND r.week_start<cur.week_start
      AND r.status IN ('ready','approved') AND p.status='ready'
      AND jsonb_typeof(p.payload#>'{editorial,reserve}')='array'
    ORDER BY r.week_start DESC,r.version DESC LIMIT 12`,[ownerId,brandId,runId])
  const fresh=result.rows.flatMap(row=>row.ideas.map(idea=>({week:row.week,idea})))
  const archived=await priorBank(pool,ownerId,brandId,runId,true)
  const used=new Set(archived.usedIds)
  const historic=archived.history.filter(i=>i.brandId===brandId && !i.archivedAt && !used.has(i.id)
    && i.verdict.state!=="blocked" && i.verdict.state!=="in_review")
    .map(i=>({concept:i.raw,condition:"გადაამოწმე ხელახლა. ამ ჩანაწერს ფაქტის დადასტურება არ შეუძლია."}))
  return [...fresh,...historic].slice(0,40)
}
