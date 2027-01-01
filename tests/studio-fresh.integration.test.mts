import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import test, { type TestContext } from "node:test"
import { currentWeek } from "../src/application/dashboard/model"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { readBrandDossier, readDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { readChannelStudy, researchScope } from "../src/infrastructure/postgres/channel-study"
import { withinStudio } from "../src/infrastructure/postgres/studio-access"
import { freshBrand, freshSource, hasFreshCycle, startFresh } from "../src/infrastructure/postgres/studio-fresh"
import { socialDeliveryFixture } from "./social-delivery-fixture"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"

const db={skip:!process.env.DATABASE_URL}
const owner="owner",brand=freshBrand
async function setup(t:TestContext){
  const env={BILLING_MODE:"flitt-sandbox",UNDA_ACCESS_MODE:"closed-beta",OPENAI_API_KEY:"offline",SOCIAL_STUDIO_ENABLED:"true"}
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k]
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old})
    process.env[k]=v
  }
  const {pool}=await socialDeliveryFixture(t)
  const week=currentWeek(),runId=randomUUID(),strategyId=randomUUID(),studyId=randomUUID()
  await pool.query(`INSERT INTO brands(id,created_at,workspace_id)
    SELECT $1,now(),workspace_id FROM brands WHERE id='brand'`,[brand])
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
    SELECT 'check',workspace_id,'studio','month',100,'approved',now(),now()+interval '1 month','studio','month' FROM brands WHERE id='brand'`)
  await pool.query(`INSERT INTO brand_profiles(brand_id,name,website,notes,site_state)
    VALUES($1,'RODO','https://rodo.ge/','current owner brief','existing')`,[brand])
  for(const [target,page] of [[brand,"17"],["brand","18"]] as const){
    const space=randomBytes(32)
    await pool.query(`INSERT INTO facebook_spaces(space,owner_id,brand_id,page,ciphertext,iv,tag)
      VALUES($1,$2,$3,$4,'token','000000000000','0000000000000000')`,
      [space,owner,target,{id:page,businessId:"47",name:target,businessName:"shared"}])
    await pool.query(`INSERT INTO ig_trial_connections(owner_id,brand_id,page_id,account,ciphertext,iv,tag)
      VALUES($1,$2,$3,$4,'token','000000000000','0000000000000000')`,[owner,target,page,{id:page+"1",pageId:page}])
    await pool.query(`INSERT INTO ad_connections(space,page_id,business_id,account_id,name,currency,timezone,status,revision,audience_research)
      VALUES($1,$2,'47','7603','shared','USD','Asia/Tbilisi',1,$3,$4)`,
      [space,page,randomUUID(),target===brand?null:{question:"other brand's active request"}])
  }
  const sample=(await completePlanningFixture(await planningFixture())).payload
  const prior={...sample.basis.payload,researchMemo:{marketKey:"old"}}
  await pool.query(`INSERT INTO brand_discovery_sessions(id,owner_user_id,brand_id,status,step,payload)
    VALUES($1,$2,$3,'confirmed','ready',$4)`,[studyId,owner,brand,prior])
  await pool.query(`INSERT INTO brand_dossiers(brand_id,session_id,revision,payload,confirmed_by)
    VALUES($1,$2,1,$3,$4)`,[brand,studyId,prior,owner])
  const channels=await withinStudio(owner,brand,()=>readChannelStudy(pool,owner,brand))
  assert.ok(channels)
  await pool.query(`INSERT INTO brand_discovery_events(session_id,revision,kind,payload)
    VALUES($1,1,'channel-study-v1',$2)`,[studyId,{...channels,status:"ready"}])
  const basis={...sample.basis,sessionId:studyId,revision:1,payload:prior}
  const oldStrategy={...sample.socialStrategy!,brandId:brand,id:strategyId,payload:{
    ...sample.socialStrategy!.payload,basis,channelStudy:{...channels,status:"ready"},council:{}}}
  const strategy=await pool.query(`INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload)
    VALUES($1,$2,$3,1,'approved',$4) RETURNING updated_at`,
    [strategyId,brand,owner,oldStrategy.payload])
  const run=await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,$2,$3,$4,2,'ready','ready',$5) RETURNING updated_at`,
    [runId,owner,brand,week,{...sample,basis,socialStrategy:oldStrategy}])
  const batch=await pool.query(`INSERT INTO weekly_post_batches(run_id,status,step,payload)
    VALUES($1,'ready','ready',$2) RETURNING updated_at`,[runId,{studioReview:true,studioReviewed:true,
      outline:scheduleFixture(),copies:{p1:copyFixture(),p2:copyFixture(),p3:copyFixture()},review:{summary:"ready",issues:[]},repairs:0}])
  const order={workspace:(await pool.query("SELECT workspace_id FROM brands WHERE id=$1",[brand])).rows[0].workspace_id,
    state:"done",attached:[],items:[{type:"image",status:"ready",job:randomUUID(),targets:[{postKey:"p1",slot:0}]}],
    estimate:{count:3,total:1,moves:[],lines:[{label:"image",credits:1,count:1}]}}
  await pool.query(`INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES
    ($1,'studio-order',$2),($1,'editor-texts','{"by":"owner","receipts":[]}')`,[runId,order])
  const input={studyId,strategyId,runId,week,channelKey:channels.key,updatedAt:run.rows[0].updated_at.toISOString(),
    postsUpdatedAt:batch.rows[0].updated_at.toISOString(),strategyUpdatedAt:strategy.rows[0].updated_at.toISOString()}
  const start=(shown=input)=>withinStudio(owner,brand,()=>startFresh(pool,owner,brand,shown))
  return {pool,input,start}
}

test("cabinet archives the previous approved work once and dispatches only the new source study",db,async t=>{
  const {pool,input}=await setup(t)
  let scheduled=0
  function request(fields:Record<string,string>={}){
    const form=new FormData()
    for(const [key,value] of Object.entries({id:brand,action:"studio.read",...fields}))form.append(key,value)
    return cabinetStudio(pool,owner,form,()=>{scheduled++})
  }
  const before=await (await request()).json() as StudioSnapshot
  assert.ok(before.canStartFresh)
  assert.equal(before.editor?.order?.state,"done")
  const action={action:"studio.fresh",expected:before.token}
  assert.equal((await request(action)).status,409)
  assert.equal((await request({...action,archive:"yes",runId:input.runId})).status,409)
  assert.equal(scheduled,0)
  const saved=await request({...action,archive:"yes"})
  assert.equal(saved.status,200)
  const after=await saved.json() as StudioSnapshot
  assert.equal(after.study?.status,"queued")
  assert.equal(after.strategy,null)
  assert.equal(after.plan,null)
  assert.equal(after.posts,null)
  assert.equal(after.earlierCycle?.strategy.objective,before.strategy?.objective)
  assert.equal(after.earlierCycle?.order?.posts.length,3)
  assert.equal(after.earlierCycle?.order?.spent,1)
  assert.equal((await request({...action,archive:"yes"})).status,409)
  assert.equal(scheduled,1)
})

test("one fresh RODO study starts at sources without reusing or deleting the old cycle, same shared ad account",db,async t=>{
  const {pool,input,start}=await setup(t)
  const snapshot=async()=>Promise.all(["brand_profiles","brand_dossiers","social_strategies","weekly_post_batches",
    "weekly_planning_events","facebook_spaces","ig_trial_connections","ad_connections","sandbox_checkouts"].map(async table=>
    (await pool.query("SELECT * FROM "+table+" ORDER BY 1")).rows))
  const before=await snapshot()
  const plan=async()=> (await pool.query("SELECT * FROM weekly_planning_runs WHERE id=$1",[input.runId])).rows[0]
  const old=await plan()
  const results=await Promise.allSettled([start(),start()])
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1)
  const success=results.find(x=>x.status==="fulfilled")
  assert.ok(success)
  const id=success.value
  assert.equal(await hasFreshCycle(pool,owner,brand),true)
  assert.equal(await hasFreshCycle(pool,"other",brand),false)
  const {studyId,strategyId,runId,week}=input
  assert.deepEqual(await freshSource(pool,owner,brand,id),{studyId,strategyId,runId,week,version:2})
  assert.equal(await freshSource(pool,"other",brand,id),null)
  assert.equal(await freshSource(pool,owner,"brand",id),null)
  assert.equal(await freshSource(pool,owner,brand,studyId),null)
  assert.equal((await readBrandDossier(pool,owner,brand))?.sessionId,studyId)
  const session=await readDiscovery(pool,owner,undefined,brand)
  assert.equal(session?.id,id)
  assert.equal(session.status,"queued")
  assert.equal(session.step,"sources")
  assert.deepEqual(session.payload,{...emptyDiscovery({website:"https://rodo.ge/",language:"ka",notes:"RODO\ncurrent owner brief"}),
    paidResearch:{...await researchScope(pool,owner,brand),status:"queued",reports:[]}})
  assert.deepEqual(await plan(),{...old,status:"superseded"})
  assert.deepEqual(await snapshot(),before)
  await assert.rejects(start())
})

test("wrong scope, stale view, pending order, stale channel, ad research or ineligible subscription cannot retire RODO",db,async t=>{
  const {pool,start,input}=await setup(t)
  await assert.rejects(startFresh(pool,owner,brand,input))
  await assert.rejects(withinStudio("other",brand,()=>startFresh(pool,"other",brand,input)))
  await assert.rejects(withinStudio(owner,"brand",()=>startFresh(pool,owner,"brand",input)))
  for(const override of [{studyId:randomUUID()},{strategyId:randomUUID()},{runId:randomUUID()},{channelKey:"old"},
    {updatedAt:"2020-01-01"},{strategyUpdatedAt:"2020-01-01"},{postsUpdatedAt:"2020-01-01"},{week:"2020-01-06"}])
    await assert.rejects(start({...input,...override}))
  await pool.query(`UPDATE ad_connections SET audience_research='{"pending":true}' WHERE page_id='17'`)
  await assert.rejects(start())
  await pool.query(`UPDATE ad_connections SET audience_research=NULL WHERE page_id='17'`)
  await pool.query(`UPDATE weekly_planning_events SET kind='hidden-order' WHERE kind='studio-order'`)
  await assert.rejects(start())
  await pool.query(`UPDATE weekly_planning_events SET kind='studio-order',payload=payload||'{"state":"working"}'::jsonb WHERE kind='hidden-order'`)
  await assert.rejects(start())
  await pool.query(`UPDATE weekly_planning_events SET payload=payload||'{"state":"done"}'::jsonb WHERE kind='studio-order'`)
  await pool.query(`UPDATE brand_profiles SET website='https://rodo.ge.example/' WHERE brand_id=$1`,[brand])
  await assert.rejects(start())
  await pool.query(`UPDATE brand_profiles SET website='https://rodo.ge/' WHERE brand_id=$1`,[brand])
  await pool.query("UPDATE sandbox_checkouts SET cycle_start=now()-interval '2 months',cycle_end=now()-interval '1 month'")
  await assert.rejects(start())
  assert.equal(await hasFreshCycle(pool,owner,brand),false)
  assert.equal((await pool.query("SELECT status FROM weekly_planning_runs WHERE id=$1",[input.runId])).rows[0].status,"ready")
  assert.equal(await readDiscovery(pool,owner,undefined,brand),null)
})
