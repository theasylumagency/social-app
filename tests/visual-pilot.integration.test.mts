import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { parseVisualInput } from "../src/application/visuals/input"
import { readVisualPolicy, VisualError } from "../src/application/visuals/policy"
import { readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { createPendingVisualGeneration, claimVisualGeneration, markVisualGenerationFailed } from "../src/infrastructure/postgres/visual-generation-store"
import { ensurePersonalWorkspace, type WorkspaceAccess } from "../src/infrastructure/postgres/workspace-store"

test("production sandbox atomically caps concurrent jobs and rolling attempts even on failed provider calls",
  { skip: !process.env.DATABASE_URL }, async t => {
  const admin = new Pool({connectionString:process.env.DATABASE_URL})
  const schema = "visual_pilot_" + randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({connectionString:process.env.DATABASE_URL, options:"-c search_path="+schema})
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA "+schema+" CASCADE"); await admin.end() })
  const dir = new URL("../db/migrations/",import.meta.url)
  for (const f of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(f,dir),"utf8"))
  const env: Record<string,string|undefined> = process.env
  const keys = ["BILLING_MODE","NODE_ENV","UNDA_VISUAL_PILOT_GLOBAL_24H","UNDA_VISUAL_PILOT_WORKSPACE_24H","UNDA_VISUAL_PILOT_PENDING"]
  for (const k of keys) {
    const old = env[k]
    t.after(() => { if (old === undefined) delete env[k]; else env[k] = old })
    delete env[k]
  }
  env.BILLING_MODE = "flitt-sandbox"
  env.NODE_ENV = "production"
  const account = async (id:string) => {
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)', [id,id+"@example.test"])
    const access = await ensurePersonalWorkspace(pool,id)
    await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ($1,$2,'solo','month',24900,'approved',now()-interval '2 days',now()+interval '28 days','solo','month')`, [id,access.workspaceId])
    return access
  }
  const a = await account("a"), b = await account("b"), c = await account("c"), d = await account("d")
  const policy = readVisualPolicy()
  const start = (access:WorkspaceAccess, requestId=randomUUID()) => createPendingVisualGeneration(pool,access,
    parseVisualInput({requestId,prompt:"test"}),policy)
  const isLimit = (code:string) => (e:unknown) => e instanceof VisualError && e.status===429 && e.code===code
  const race = async (accounts:WorkspaceAccess[], expected:number, code:string) => {
    const results = await Promise.allSettled(accounts.map(access=>start(access)))
    const ids = results.flatMap(r=>r.status==="fulfilled"?[r.value.id]:[])
    assert.equal(ids.length,expected)
    for (const r of results) if(r.status==="rejected") assert.ok(isLimit(code)(r.reason),String(r.reason))
    return ids
  }
  const request = randomUUID()
  const first = await start(a,request)
  const others = await race([a,a,a,a,a,a],2,"pilot_pending_limit")
  assert.equal((await start(a,request)).id,first.id)
  for(const id of [first.id,...others]){
    const claim = (await claimVisualGeneration(pool,id))!
    await markVisualGenerationFailed(pool,id,claim.token,"failed")
  }
  assert.equal((await readVisualWallet(pool,a)).availableCredits,300)
  const failures = async (access:WorkspaceAccess,n:number) => {
    await pool.query(`INSERT INTO visual_generations(id,workspace_id,request_id,request_fingerprint,prompt,model,quality,
        aspect_ratio,request_kind,status,created_at,completed_at)
      SELECT gen_random_uuid(),$1,gen_random_uuid(),'test','case','test','low','1:1','generate','failed',
        now()-interval '23 hours 59 minutes',now() FROM generate_series(1,$2::integer)`,[access.workspaceId,n])
  }
  await failures(a,26)
  await race([a,a,a,a],1,"pilot_workspace_limit")
  assert.equal((await readVisualWallet(pool,a)).availableCredits,299)
  await failures(b,29)
  await failures(c,29)
  // Two slots left globally, across independent workspaces and connections.
  await race([b,c,d],2,"pilot_global_limit")
  assert.equal((await pool.query("SELECT count(*)::int n FROM visual_generations")).rows[0].n,90)
  await assert.rejects(start(d),isLimit("pilot_global_limit"))
  assert.equal((await start(a,request)).id,first.id)
  await pool.query("UPDATE visual_generations SET created_at=now()-interval '24 hours 1 second' WHERE id=$1",[first.id])
  await start(a)
  const fresh = await account("fresh")
  env.UNDA_VISUAL_PILOT_GLOBAL_24H="92"
  env.UNDA_VISUAL_PILOT_PENDING="1"
  await start(fresh)
  await assert.rejects(start(fresh),isLimit("pilot_pending_limit"))
  env.UNDA_VISUAL_PILOT_WORKSPACE_24H="1"
  await assert.rejects(start(fresh),isLimit("pilot_workspace_limit"))
  env.UNDA_VISUAL_PILOT_GLOBAL_24H="99999999" // invalid overrides fall back to safe defaults
  env.UNDA_VISUAL_PILOT_WORKSPACE_24H="-1"
  await assert.rejects(start(fresh),isLimit("pilot_global_limit"))
  env.NODE_ENV="test"
  await start(fresh)
})
