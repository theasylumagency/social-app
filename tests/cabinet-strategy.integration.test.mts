import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile,readdir} from "node:fs/promises"
import {Pool} from "pg"
import {cabinetStrategy,StrategyConflict,type StrategyCommand} from "../src/infrastructure/postgres/cabinet-strategy-store"
import {shift,type Report} from "../src/application/analytics/brand-overview"

test("paid cabinet: identity, history, approvals, preserved rationale and weekly decisions",{skip:!process.env.DATABASE_URL},async t=>{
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
  let value=10
  const run=(cmd:StrategyCommand={action:"read"},brand="a",user="u")=>cabinetStrategy(pool,user,brand,cmd,async(_u,_b,_a,start):Promise<Report>=>({
    status:"ready",series:[{channel:"facebook",points:Array.from({length:56},(_,i)=>({date:shift(start,i),views:value,posts:1,engagement:value,followers:1}))}]
  }))
  assert.equal(await run(undefined,"a","other"),null)
  const view=(await run())!
  assert.equal(view.previous[0]?.body,"prior note")
  assert.equal(view.archive.length,0)
  assert.equal(view.draft?.threshold,53)
  assert.equal(view.frame.weeks[0]!.views,70)
  const cmd={action:"approve" as const,version:view.version}
  await assert.rejects(run(cmd,"b"),StrategyConflict)
  const both=await Promise.allSettled([run(cmd),run(cmd)])
  assert.equal(both.filter(r=>r.status==="fulfilled").length,1)
  const a=(await run())!
  assert.equal(a.archive.length,1);assert.equal(a.draft,null)
  const feedback=(await run({action:"revise",version:a.version,reason:"readers",format:"single",priority:"awareness"}))!
  assert.equal(feedback.current?.id,a.current?.id)
  assert.equal(feedback.draft?.signal,"views")
  const kept=(await run({action:"keep",version:feedback.version,reason:"keep testing"}))!
  assert.equal(kept.current?.id,a.current?.id);assert.equal(kept.draft,null)
  await pool.query("UPDATE cabinet_strategy_events SET recorded_at=recorded_at-interval '80 days'")
  value=1
  const [first,again]=await Promise.all([run(),run()])
  assert.equal(first?.archive.length,4);assert.equal(again?.archive.length,4)
  assert.equal(first?.archive[0]?.assessment?.state,"change")
  assert.equal(first?.current?.id,a.current?.id)
  assert.notEqual(first?.draft?.format,a.current?.plan.format)
  const updated=(await run({action:"approve",version:first!.version}))!
  assert.equal(updated.draft,null)
  assert.notEqual(updated.current?.id,a.current?.id)
  assert.equal(updated.archive.at(-1)?.frame.weeks.at(-1)?.engagement,70)
  assert.equal((await run(undefined,"b"))?.previous.length,0)
  assert.equal((await run(undefined,"b"))?.frame.status,"disconnected")
  assert.equal((await run(undefined,"b"))?.frame.weeks[0]?.views,null)
  await pool.query("UPDATE brand_profiles SET archived=true WHERE brand_id='b'")
  assert.equal(await run(undefined,"b"),null)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()")
  assert.equal(await run(),null)
})
