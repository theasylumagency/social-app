import {cabinetWeek,WeekInputError} from "../src/infrastructure/postgres/cabinet-week-store"
import type {WeekAction} from "../src/lib/brand/week"
import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile,readdir} from "node:fs/promises"
import {Pool} from "pg"
import {cabinetStrategy,StrategyConflict,type StrategyCommand} from "../src/infrastructure/postgres/cabinet-strategy-store"
import {shift,type Report} from "../src/application/analytics/brand-overview"

test("weekly outlines: ownership, versioned edits, archive and review",{skip:!process.env.DATABASE_URL},async t=>{
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  const schema="test_cabinet_"+randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(s=>s.endsWith(".sql")).sort())await pool.query(await readFile(new URL(file,path),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('u','User','u@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','u');
    INSERT INTO brands(id,created_at,workspace_id) VALUES('a',now(),'w'),('b',now(),'w');
    INSERT INTO brand_profiles(brand_id,name) VALUES('a','One'),('b','Two');
    INSERT INTO brand_work_notes VALUES('a','strategy','all','prior note',now());
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
    INSERT INTO social_provider_profiles(id,brand_id,provider,provider_profile_ref) VALUES('p','a','zernio','prof');
    INSERT INTO social_publishing_accounts(id,brand_id,channel,display_name) VALUES('d','a','facebook','Test');
    INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,provider_account_ref,connection_status,can_fetch_analytics)
      VALUES('binding','d','a','facebook','zernio','prof','ref','connected',true);
  `)
  const now=new Date("2026-12-15T08:00Z"),start="2026-12-14"
  const strategy=(action:StrategyCommand,when=now,owner="u",brand="a")=>cabinetStrategy(pool,owner,brand,action,async(_u,_b,_a,first):Promise<Report>=>({
    status:"ready",series:[{channel:"facebook",points:Array.from({length:56},(_,i)=>({date:shift(first,i),views:0,posts:0,engagement:0,followers:1}))}]
  }),when)
  const run=(action:WeekAction={action:"read"},date=start,when=now,owner="u",brand="a")=>
    cabinetWeek(pool,owner,brand,date,action,when,()=>strategy({action:"read"},when,owner,brand))
  await pool.query("INSERT INTO brand_work_notes VALUES('a','week','2026-12-07','old note',now())")
  assert.equal(await run(undefined,start,now,"other"),null)
  assert.equal((await run())!.changes.length,0)
  assert.equal((await run(undefined,start,now,"u","b"))!.plan!.items.length,0)
  const before=(await run(undefined,"2026-12-07"))!
  assert.equal(before.plan,null)
  assert.equal(before.measurement?.views,0)
  assert.equal(before.notes,"old note")
  const runId=randomUUID()
  await pool.query("INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload) VALUES($1,'u','a','2026-11-30',1,'approved','ready',$2)",
    [runId,{objective:{objective:"earlier goal"}}])
  await pool.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES($1,'ready','ready',$2)",
    [runId,{outline:{cadenceReason:"one topic",posts:[{title:"story",format:"text",channels:[{channel:"facebook"}],dayOffset:2,why:"share"}]}}])
  const old=(await run(undefined,"2026-11-30"))!
  assert.equal(old.plan?.items[0]?.date,"2026-12-02")
  assert.equal(old.plan?.basis,"one topic")
  assert.deepEqual(old.published,[])
  assert.ok(old.legacy)
  const initial=(await strategy({action:"read"}))!
  const active=(await strategy({action:"approve",version:initial.version}))!
  const [a,b]=await Promise.all([run(),run()])
  assert.equal(a!.plan?.strategy,active.current!.id)
  assert.equal(a!.changes.length,1)
  assert.equal(a!.version,b!.version)
  assert.equal((await run(undefined,"2026-12-21"))!.changes.length,0)
  const item=a!.plan!.items[0]!
  const edit={action:"edit" as const,version:a!.version,reason:"change",edit:{focus:"new",stage:1,items:[item]}}
  for(const items of [[{...item,date:start}],[{...item,channel:"instagram" as const}],Array(6).fill(item)])
    await assert.rejects(run({...edit,edit:{...edit.edit,items}}),WeekInputError)
  const result=(await run(edit))!
  assert.equal(result.changes.length,2)
  assert.equal(result.plan!.focus,"new")
  await assert.rejects(run(edit),StrategyConflict)
  const later=new Date("2026-12-16T10:00Z")
  const frozen=(await run(undefined,start,later))!
  await assert.rejects(run({...edit,edit:{...edit.edit,items:[]},version:frozen.version},start,later),WeekInputError)
  const monday=new Date("2026-12-21T10:00Z")
  const past=(await run(undefined,start,monday))!
  assert.equal(past.proposal,null)
  assert.equal(past.plan!.focus,"new")
  const reviewed=(await run({action:"review",reason:"lesson",version:past.version},start,monday))!
  assert.equal(reviewed.conclusion,"lesson")
  assert.equal(reviewed.changes.length,3)
  assert.equal(reviewed.changes.at(-1)!.body.focus,a!.plan!.focus)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()")
  assert.equal(await run(),null)
})
