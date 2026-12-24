import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { listVisualGenerationsForWorkspace } from "../src/infrastructure/postgres/visual-generation-store"
import { editWorkspace } from "../src/lib/billing/workspace"

test("brand drafts accept only owned, stored images, keep order, and count the first committed use once",
  { skip: !process.env.DATABASE_URL }, async t => {
  const admin = new Pool({connectionString:process.env.DATABASE_URL})
  const schema = "draft_visuals_" + randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({connectionString:process.env.DATABASE_URL, options:"-c search_path="+schema})
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA "+schema+" CASCADE"); await admin.end() })
  const dir = new URL("../db/migrations/",import.meta.url)
  for (const f of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(f,dir),"utf8"))
  process.env.BILLING_MODE="flitt-sandbox"
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
    ('owner','owner','owner@example.test',true),('other','other','other@example.test',true)`)
  const owner = await ensurePersonalWorkspace(pool,"owner"), other = await ensurePersonalWorkspace(pool,"other")
  await pool.query(`INSERT INTO brands(id,created_at,workspace_id) VALUES
    ('brand:a',now(),$1),('brand:b',now(),$1),('brand:c',now(),$2)`,[owner.workspaceId,other.workspaceId])
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
    VALUES ('order',$1,'studio','month',59900,'approved',now()-interval '1 day',now()+interval '29 days','studio','month')`,[owner.workspaceId])
  const visual = async (brand:string, status="succeeded", stored=true) => {
    const id=randomUUID()
    await pool.query(`INSERT INTO visual_generations (id,workspace_id,brand_id,request_id,request_fingerprint,prompt,
        model,quality,aspect_ratio,request_kind,status,completed_at,metadata)
        SELECT $1,b.workspace_id,b.id,$1,'request','test','fixture','low','1:1','generate',$3,
          CASE WHEN $3='pending' THEN NULL ELSE now() END,'{"example":true}'::jsonb
          FROM brands b WHERE b.id=$2`, [id,brand,status])
    if(status==="succeeded"&&stored)await pool.query(`INSERT INTO visual_assets(generation_id,content,width,height)
      VALUES($1,$2,1,1)`,[id,Buffer.from([1])])
    return id
  }
  const first=await visual("brand:a"),second=await visual("brand:a")
  const pending=await visual("brand:a","pending"),failed=await visual("brand:a","failed")
  const missing=await visual("brand:a","succeeded",false)
  const otherBrand=await visual("brand:b"), otherAccount=await visual("brand:c")
  const history = await listVisualGenerationsForWorkspace(pool,owner,{brandId:"brand:a"})
  assert.deepEqual(new Set(history.map(g=>g.id)),new Set([first,second,pending,failed,missing]))
  assert.equal((await listVisualGenerationsForWorkspace(pool,owner)).length,6)
  assert.deepEqual(await listVisualGenerationsForWorkspace(pool,owner,{brandId:"brand:c"}),[])
  assert.deepEqual(await listVisualGenerationsForWorkspace(pool,owner,{id:first,brandId:"brand:b"}),[])
  const save = (images:string[]|null, body="text", section="content") => {
    const form = new FormData()
    form.set("action",section); form.set("id","brand:a"); form.set("body",body)
    if(images)form.set("includeVisuals","yes")
    for(const id of images??[])form.append("visual",id)
    return editWorkspace(pool,"owner",form)
  }
  const draft = async () => (await pool.query("SELECT body,visuals FROM brand_work_notes WHERE section='content'")).rows[0]
  const metadata = async () => (await pool.query("SELECT metadata FROM visual_generations WHERE id=$1",[first])).rows[0].metadata
  for (const invalid of [otherAccount,otherBrand,failed,pending,missing,randomUUID(),"bad"]) {
    assert.equal(await save([first,invalid]),null)
  }
  assert.equal(await save(Array.from({length:11},()=>first)),null)
  assert.equal(await draft(),undefined)
  assert.deepEqual(await metadata(),{example:true})
  assert.equal(await save([second,first,first.toUpperCase()]),"brand:a")
  const initial = await metadata()
  assert.ok(initial.firstAttachedAt)
  assert.equal(initial.firstAttachedBrandId,"brand:a")
  assert.equal(initial.example,true)
  assert.deepEqual(await draft(),{body:"text",visuals:[second,first]})
  await save(null,"changed")
  assert.deepEqual(await draft(),{body:"changed",visuals:[second,first]})
  assert.equal(await save([otherAccount],"other","week"),"brand:a")
  await save([],"removed")
  assert.deepEqual(await draft(),{body:"removed",visuals:[]})
  await save([first])
  assert.deepEqual(await metadata(),initial)
  assert.equal((await pool.query("SELECT * FROM visual_credit_ledger")).rowCount,0)
  await pool.query(`INSERT INTO visual_generations (id,workspace_id,brand_id,request_id,request_fingerprint,prompt,
    model,quality,aspect_ratio,request_kind,status)
    SELECT gen_random_uuid(),$1,'brand:a',gen_random_uuid(),'f','p','model','low','1:1','generate','pending'
      FROM generate_series(1,51)`,[owner.workspaceId])
  const limited=await listVisualGenerationsForWorkspace(pool,owner,{brandId:"brand:a"})
  assert.equal(limited.length,50)
  assert.ok(limited.every(v=>v.status==="pending"))
})
