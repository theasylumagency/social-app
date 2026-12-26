import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { readEditorialHistory, editorialPageSize } from "../src/infrastructure/postgres/editorial-history"

test("saved revisions keep the actual prior draft, visual order, separate reel observations and restricted brand history",
  {skip: !process.env.DATABASE_URL},async t=>{
  const schema = "editorial_test_"+randomUUID().replaceAll("-","")
  const connectionString = process.env.DATABASE_URL!
  const admin = new Pool({connectionString})
  const url = new URL(connectionString)
  url.searchParams.set("options","-c search_path="+schema)
  const pool = new Pool({connectionString:url.href,max:1})
  t.after(async()=>{
    await pool.end()
    try {await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE")} finally {await admin.end()}
  })
  for(const [key,value] of Object.entries({UNDA_ACCESS_MODE:"closed-beta",BILLING_MODE:"flitt-sandbox",
    META_TRIAL_OWNER_ID:"editor",SOCIAL_PUBLISHING_ENABLED:"false"})){
    const saved=process.env[key]
    process.env[key]=value
    t.after(()=>{if(saved===undefined) delete process.env[key];else process.env[key]=saved})
  }
  await admin.query("CREATE SCHEMA "+schema)
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  const migrations=new URL("../db/migrations/",import.meta.url)
  for (const file of (await readdir(migrations)).filter(n=>n.endsWith(".sql")&&n.slice(0,4)<"0051").sort())
    await pool.query(await readFile(new URL(file,migrations),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
      ('editor','Editor','editor@example.test',true),('other','Other','other@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('studio','editor'),('outside','other');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      SELECT 'checkout-'||id,id,'studio','month',69900,'approved',now()-interval '1 day',now()+interval '20 days','studio','month',now()
      FROM workspaces;
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('a','studio',now()),('b','studio',now()),('c','outside',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('a','A'),('b','B'),('c','C');
    INSERT INTO brand_work_notes(brand_id,section,period,body) VALUES ('a','content','2026-12-21','before');
  `)
  const reel = randomUUID()
  await pool.query(`INSERT INTO reel_jobs
    (id,owner_id,brand_id,request_id,concept,goal,profile,state,direction,omni_prompt,rendered_request_at,observation)
    VALUES($1,'editor','a',gen_random_uuid(),'two cups','attention','{}','ready','{}','private prompt',now(),'Codex observation')`,[reel])
  await pool.query(await readFile(new URL("0051_editorial_history.sql",migrations),"utf8"))
  const read=async(owner="editor",brand="a")=>(await readEditorialHistory(pool,owner,brand)).entries
  assert.deepEqual(await read(),[]) // No invented backfill or invented author.
  const [one,two,sibling]=[randomUUID(),randomUUID(),randomUUID()] as const
  for(const id of [one,two,sibling]){
    await pool.query(`INSERT INTO visual_generations
      (id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,aspect_ratio,request_kind,status,completed_at)
      VALUES($1,'studio',$2,gen_random_uuid(),'photo','fixture','test','low','9:16','generate','succeeded',now())`,[id,id===sibling?"b":"a"])
    await pool.query("INSERT INTO visual_assets(generation_id,content,width,height) VALUES($1,$2,1,1)",[id,Buffer.of(12)])
  }
  const save = (body:string,visuals:string[])=>pool.query(`INSERT INTO brand_work_notes(brand_id,section,period,body,visuals)
    VALUES('a','content','2026-12-21',$1,$2) ON CONFLICT(brand_id,section,period)
    DO UPDATE SET body=excluded.body,visuals=excluded.visuals,updated_at=now()`,[body,visuals])
  await pool.query("BEGIN")
  await pool.query("SELECT set_config('unda.editorial_reason',$1,true)",["remove sales pitch"])
  await save("after",[one,two])
  await pool.query("COMMIT")
  await save("after",[one,two])
  await save("after",[two,one])
  await pool.query("BEGIN")
  await save("never committed",[])
  await pool.query("ROLLBACK")
  const notes=await read()
  assert.equal(notes.length,2)
  assert.deepEqual(notes[1]?.before,{body:"before",visuals:[]})
  assert.equal(notes[1]?.reason,"remove sales pitch")
  assert.deepEqual(notes[0]?.before,notes[1]?.after)
  assert.deepEqual(notes[0]?.after.visuals,[two,one])
  assert.equal(notes[0]?.reason,null)
  assert.ok(notes[0]?.savedAt instanceof Date)
  await save("after",[two,sibling])
  assert.deepEqual((await read())[0]?.after.visuals,[two])
  await pool.query("UPDATE reel_jobs SET inspection='done',inspection_at=now(),inspection_note='AI comparison' WHERE id=$1",[reel])
  await pool.query("UPDATE reel_jobs SET feedback='warm',audience='ten views' WHERE id=$1",[reel])
  await pool.query("UPDATE reel_jobs SET feedback='warmer',observation='' WHERE id=$1",[reel])
  await pool.query("UPDATE reel_jobs SET feedback=feedback WHERE id=$1",[reel])
  const films=(await read()).filter(r=>r.reelId===reel)
  assert.equal(films.length,3)
  assert.equal(films[0]?.before?.feedback,"warm")
  assert.equal(films[0]?.after.feedback,"warmer")
  assert.equal(films[0]?.before?.observation,"Codex observation")
  assert.equal(films[0]?.after.observation,"")
  assert.equal(films[0]?.after.audience,"ten views")
  assert.equal(films[1]?.kind,"reel_feedback")
  assert.equal(films[2]?.kind,"reel_inspection")
  assert.equal(films[2]?.before,null)
  assert.deepEqual(films[2]?.after,{inspection:"AI comparison"})
  assert.doesNotMatch(JSON.stringify(films),/private prompt/)
  assert.deepEqual(await read("other","a"),[])
  assert.deepEqual(await read("editor","b"),[])
  process.env.META_TRIAL_OWNER_ID="other"
  assert.equal((await read()).length,3)
  await pool.query("INSERT INTO brand_work_notes(brand_id,section,period,body) VALUES('a','strategy','all','new note')")
  assert.equal((await read())[0]?.before,null)
  for(let i=0;i<editorialPageSize;i++) await save("edit-"+i,[])
  const recent=await readEditorialHistory(pool,"editor","a")
  assert.ok(recent.hasOlder)
  assert.equal(recent.entries.length,editorialPageSize)
  assert.equal(recent.entries[0]?.after.body,"edit-"+(editorialPageSize-1))
  await pool.query("UPDATE brand_profiles SET archived=true WHERE brand_id='a'")
  assert.deepEqual(await read(),[])
  await pool.query("UPDATE brand_profiles SET archived=false WHERE brand_id='a'")
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE workspace_id='studio'")
  assert.deepEqual(await read(),[])
})
