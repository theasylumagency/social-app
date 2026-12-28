import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile,readdir} from "node:fs/promises"
import {Pool} from "pg"
import {getFreeStudy,canStartStudy,startFreeStudy,retryFreeStudy} from "../src/lib/brand/free-study"
import {cabinetStrategy} from "../src/infrastructure/postgres/cabinet-strategy-store"
import {cabinetWeek} from "../src/infrastructure/postgres/cabinet-week-store"
import {editWorkspace} from "../src/lib/billing/workspace"
import {currentWeek} from "../src/application/dashboard/model"

const website="https://example.com/"
const input={name:"River",notes:"",website}
const page={url:website,name:"River",description:"ადგილობრივი ტურები შაბათ-კვირას",topics:["ტურები","რეგიონები"],contact:true}

test("one study per verified account, recoverable failures, immutable website, same brand after upgrade",{skip:!process.env.DATABASE_URL},async t=>{
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  const schema="test_study_"+randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(s=>s.endsWith(".sql")).sort())await pool.query(await readFile(new URL(file,path),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified")
      SELECT candidate,candidate,candidate||'@example.test',candidate<>'notverified' FROM unnest(ARRAY['a','b','paid','notverified','expired','stale','retry','offline']) AS candidate;
    INSERT INTO workspaces(id,owner_user_id) SELECT 'w'||id,id FROM auth_user WHERE id NOT IN ('a','b');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES('paid','wpaid','solo','month',24900,'approved',now(),now()+interval '1 month','solo','month'),
       ('expired','wexpired','solo','month',24900,'approved',now()-interval '2 months',now()-interval '1 month','solo','month');
  `)
  let reads=0
  const read=async()=>{reads++;return page}
  for(const id of ["expired","paid","notverified"]){
    assert.equal(await canStartStudy(pool,id),false)
    assert.equal(await startFreeStudy(pool,id,input,read),null)
  }
  assert.equal(await canStartStudy(pool,"a"),true)
  let release=()=>{}
  const pause=new Promise<void>(ok=>{release=ok})
  const started=Promise.withResolvers<void>()
  const first=startFreeStudy(pool,"a",input,async()=>{started.resolve();await pause;return read()})
  await started.promise
  try{
    assert.equal(await canStartStudy(pool,"a"),false)
    assert.equal((await startFreeStudy(pool,"a",{...input,website:"other.com"},read))?.status,"running")
    assert.equal((await retryFreeStudy(pool,"a","",read))?.status,"running")
  }finally{release()}
  const done=await first
  assert.equal(done?.status,"ready",done?.error)
  assert.ok(done.result&&done.brandId&&done.durationMs!==null)
  assert.ok(done.result.engine!=="diagnosis")
  const brand=done.brandId, start=currentWeek()
  assert.equal((await startFreeStudy(pool,"a",{...input,website:"other.com"},read))?.website,website)
  assert.equal((await retryFreeStudy(pool,"a","",read))?.brandId,brand)
  assert.equal(reads,1)
  assert.equal(await getFreeStudy(pool,"b"),null)
  assert.equal((await pool.query("SELECT * FROM brands")).rowCount,1)
  assert.equal((await pool.query("SELECT * FROM cabinet_strategy_events WHERE kind='approved'")).rowCount,0)
  for(const table of ["cabinet_week_versions","weekly_post_batches","social_content_schedules","social_publication_inputs"])
    assert.equal((await pool.query("SELECT * FROM "+table)).rowCount,0)
  for(const action of ["archive","save","week","strategy","content"]){
    const form=new FormData()
    for(const [k,v] of Object.entries({action,id:brand,name:"Changed",website:"other.com",body:"new text"}))form.set(k,v)
    assert.equal(await editWorkspace(pool,"a",form),null)
  }
  assert.equal(await cabinetStrategy(pool,"a",brand,{action:"read"}),null)
  assert.equal(await cabinetWeek(pool,"a",brand,start,{action:"read"}),null)
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
    SELECT 'upgrade',id,'solo','month',24900,'approved',now(),now()+interval '1 month','solo','month' FROM workspaces WHERE owner_user_id='a'`)
  const upgraded=await cabinetStrategy(pool,"a",brand,{action:"read"})
  assert.equal(upgraded?.current,null)
  assert.deepEqual(upgraded?.draft,done.result.plan)
  const paidWeek=await cabinetWeek(pool,"a",brand,start,{action:"read"})
  assert.deepEqual(paidWeek?.plan?.items.map(i=>i.title),done.result.week.items.map(i=>i.title))
  // A proposed channel isn't a connection. When the user actually links
  // Facebook, preserve the topics, require approval, and save exactly once.
  await pool.query("INSERT INTO social_provider_profiles(id,brand_id,provider,provider_profile_ref) VALUES('profile',$1,'zernio','account')",[brand])
  await pool.query("INSERT INTO social_publishing_accounts(id,brand_id,channel,display_name) VALUES('dest',$1,'facebook','River')",[brand])
  await pool.query(`INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,provider_account_ref,connection_status,can_fetch_analytics)
    VALUES('connect','dest',$1,'facebook','zernio','account','ref','connected',false)`,[brand])
  const linked=await cabinetStrategy(pool,"a",brand,{action:"read"})
  assert.deepEqual(linked?.draft?.roles.map(r=>r.channel),["facebook"])
  const approved=await cabinetStrategy(pool,"a",brand,{action:"approve",version:linked!.version})
  assert.ok(approved?.current)
  const saved=await cabinetWeek(pool,"a",brand,start,{action:"read"})
  assert.deepEqual(saved?.plan?.items.map(i=>i.title),done.result.week.items.map(i=>i.title))
  assert.ok(saved?.plan?.items.every(i=>i.channel==="facebook"))
  assert.equal(saved?.plan?.strategy,approved.current.id)
  const again=await cabinetWeek(pool,"a",brand,start,{action:"read"})
  assert.equal(again?.version,saved?.version)
  assert.equal(again?.changes.length,1)
  assert.deepEqual(await getFreeStudy(pool,"a"),done)
  assert.equal(await cabinetStrategy(pool,"paid",brand,{action:"read"}),null)
  const fresh=await startFreeStudy(pool,"b",{name:"სხვა",website:"",notes:"ვთავაზობთ ტურებს იმერეთში."},read)
  assert.equal(fresh?.status,"ready")
  assert.notEqual(fresh?.brandId,brand)
  assert.equal(reads,1)
  const failure=async()=>{throw Error("unavailable")}
  const failed=await startFreeStudy(pool,"retry",input,failure)
  assert.equal(failed?.status,"failed")
  assert.equal(failed?.brandId,null)
  assert.equal((await startFreeStudy(pool,"retry",{...input,website:"other.com"},read))?.website,website)
  assert.equal((await retryFreeStudy(pool,"retry","",read))?.status,"ready")
  assert.equal((await startFreeStudy(pool,"offline",input,failure))?.status,"failed")
  const fallback=await retryFreeStudy(pool,"offline","ვთავაზობთ ტურებს იმერეთში.",failure)
  assert.equal(fallback?.status,"ready")
  assert.equal(fallback.website,website)
  assert.equal(fallback.result?.evidence.site,null)
  await pool.query(`INSERT INTO free_studies(owner_id,workspace_id,status,input,attempt_id,lease_until)
    VALUES('stale','wstale','running',$1,$2,now()-interval '1 minute')`,[input,randomUUID()])
  assert.equal((await getFreeStudy(pool,"stale"))?.status,"failed")
  assert.equal((await retryFreeStudy(pool,"stale","",read))?.status,"ready")
})
