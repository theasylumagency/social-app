import {DiscussionConflict} from "../src/infrastructure/postgres/cabinet-discussion-store"
import type {Discuss} from "../src/lib/brand/discussion"
import {cabinetWeek} from "../src/infrastructure/postgres/cabinet-week-store"
import type {WeekAction} from "../src/lib/brand/week"
import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile,readdir} from "node:fs/promises"
import {Pool} from "pg"
import {cabinetStrategy,type StrategyCommand} from "../src/infrastructure/postgres/cabinet-strategy-store"
import {shift,type Report} from "../src/application/analytics/brand-overview"

test("discussions share locks with decisions, respect ownership, bind choices, retry once and never publish",{skip:!process.env.DATABASE_URL},async t=>{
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
    cabinetWeek(pool,owner,brand,date,action,when,(_pool,_o,_b,cmd)=>strategy(cmd,when,owner,brand))
  const message=(version:string,text:string,target="main"):Discuss=>({action:"discuss",version,key:randomUUID(),target,input:{kind:"message",text}})
  const choose=(version:string,parent:string,index:number,target="main"):Discuss=>({action:"discuss",version,key:randomUUID(),target,input:{kind:"select",parent,index}})
  const first=(await strategy({action:"read"}))!
  const why=message(first.version,"რატომ ასეთი სტრატეგია?")
  assert.equal(await strategy(why,now,"stranger"),null)
  const read=(await strategy(why))!
  assert.equal(read.version,first.version)
  assert.equal(read.archive.length,0)
  assert.equal(read.discussion!.entries[0]!.outcome,"answered")
  const live=(await strategy({action:"approve",version:first.version}))!
  const offer=(await strategy(message(live.version,"გაყიდვებზე გადავიდეთ")))!
  assert.equal(offer.version,live.version)
  assert.equal(offer.current!.id,live.current!.id)
  assert.equal(offer.draft,null)
  const proposal=offer.discussion!.entries[0]!
  const rejected=(await strategy(choose(live.version,proposal.id,1)))!
  assert.equal(rejected.current!.id,live.current!.id)
  assert.equal(rejected.draft,null)
  await assert.rejects(strategy(choose(live.version,proposal.id,0)),DiscussionConflict)
  const proposal2=(await strategy(message(live.version,"დიალოგი უფრო მაინტერესებს")))!
  const revision=(await strategy(choose(live.version,proposal2.discussion!.entries[0]!.id,0)))!
  assert.equal(revision.current!.id,live.current!.id)
  assert.equal(revision.draft!.priority,"dialogue")
  const view=(await run())!
  assert.equal(view.discussion!.entries.length,0)
  assert.equal(view.changes.length,1)
  const accepted=(await run({action:"discuss",target:"main",version:view.version,key:randomUUID(),input:{kind:"acceptWeek"}}))!
  assert.equal(accepted.accepted,true)
  const target=accepted.discussion!.targets[0]!
  const question=message(accepted.version,"რატომ სამშაბათს?",target)
  const after=(await run(question))!
  assert.equal(after.accepted,true)
  assert.equal(after.version,accepted.version)
  assert.deepEqual(after.plan,accepted.plan)
  assert.equal(after.discussion!.entries[0]!.outcome,"answered")
  await assert.rejects(run({...question,input:{kind:"message",text:"პარასკევს გადავიტანოთ"}}),DiscussionConflict)
  const thought=message(after.version,"პარასკევს ხომ არ ჯობია?",target)
  const preview=(await run(thought))!
  assert.equal(preview.version,accepted.version)
  assert.equal(preview.discussion!.entries[0]!.outcome,"proposed")
  assert.equal(preview.discussion!.entries[0]!.options.length,2)
  assert.equal(preview.accepted,true)
  await assert.rejects(run(choose(preview.version,thought.key,0)),DiscussionConflict)
  const request=choose(preview.version,thought.key,0,target)
  const both=await Promise.all([run(request),run(request)])
  assert.equal(both[0]!.version,both[1]!.version)
  const moved=both[0]!
  assert.equal(moved.plan!.items[0]!.date,"2026-12-18")
  assert.equal(moved.accepted,false)
  assert.equal(moved.plan!.basis,accepted.plan!.basis)
  assert.equal(moved.changes.length,accepted.changes.length+1)
  assert.equal(moved.discussion!.entries.filter(e=>e.id===request.key).length,1)
  assert.equal(moved.discussion!.targets[0],target)
  await assert.rejects(run(message(accepted.version,"ხუთშაბათს გადაიტანე",target)),DiscussionConflict)
  const another=message(moved.version,"შაბათს გადავიტანოთ",target)
  const done=(await run(another))!
  assert.equal(done.plan!.items[0]!.date,"2026-12-19")
  assert.equal(done.changes.length,moved.changes.length+1)
  assert.equal((await run(another))!.changes.length,done.changes.length)
  const unclear=(await run(message(done.version,"რაღაც ჩვენი არ არის",target)))!
  const topic=(await run(choose(done.version,unclear.discussion!.entries[0]!.id,0,target)))!
  assert.equal(topic.version,done.version)
  const name=(await run(message(done.version,"წიგნის მეორე თავი",target)))!
  assert.equal(name.discussion!.entries[0]!.outcome,"proposed")
  const renamed=(await run(choose(done.version,name.discussion!.entries[0]!.id,0,target)))!
  assert.equal(renamed.plan!.items[0]!.title,"წიგნის მეორე თავი")
  assert.equal(renamed.discussion!.targets[0],target)
  assert.equal(renamed.discussion!.entries[0]!.target,target)
  assert.equal((await run(undefined,start,now,"u","b"))!.discussion!.entries.length,0)
  assert.equal((await run(undefined,shift(start,7)))!.discussion!.entries.length,0)
  assert.equal((await pool.query("SELECT count(*) FROM social_content_schedules")).rows[0].count,"0")
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()")
  assert.equal(await run(another),null)
})
