import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import test, { type TestContext } from "node:test"
import { AdAttempts } from "../src/infrastructure/postgres/ad-attempts"
import { researchDesk } from "../src/infrastructure/postgres/audience-research"
import { FacebookStore } from "../src/infrastructure/postgres/facebook-store"
import { socialDeliveryFixture } from "./social-delivery-fixture"
import { strategyProposal } from "./social-strategy-fixture"

const database = {skip:!process.env.DATABASE_URL}
const owner = {ownerId:"owner",brandId:"brand",sessionId:"login",review:false}
const inquiry = {
  question:"მოტობლოკის პოსტისთვის რამდენად ცვლის ინტერესი აუდიტორიის ზომას?",
  plan:{country:"GE",groups:[{mode:"broad" as const,terms:[]},{mode:"any" as const,terms:["Tractor"]}]},
}

async function setup(t:TestContext,businessId="2956711234714981") {
  const {pool}=await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('other','Other','other@example.test',true);
    INSERT INTO auth_session(id,"userId",token,"updatedAt","expiresAt")
      VALUES ('login','owner','first-session',now(),now()+interval '1 day');
    INSERT INTO brands(id,created_at,workspace_id) SELECT 'second',now(),workspace_id FROM brands WHERE id='brand';
    INSERT INTO brand_profiles(brand_id,name) VALUES ('brand','Example'),('second','Second')`)
  const strategyId=randomUUID()
  await pool.query(`INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload)
    VALUES($1,'brand','owner',1,'proposed',$2)`,[strategyId,{proposal:strategyProposal()}])
  const open=()=>researchDesk(pool,owner.ownerId,owner.brandId,strategyId)
  assert.equal(await open(),undefined)
  const page={id:"17",businessId,name:"Example",businessName:"Example"}
  const fb=new FacebookStore(pool,randomBytes(32).toString("base64"),true)
  assert.ok(await fb.consume(owner,await fb.start(owner)))
  assert.ok(await fb.take(owner,await fb.select(owner,"test-user")))
  await fb.bind(owner,{page,token:"test-page"})
  assert.equal(await open(),undefined)
  const ads=new AdAttempts(pool)
  const ids=[page.id,page.businessId] as const
  const state=await ads.start(owner,...ids)
  assert.ok(await ads.consume(owner,state,...ids))
  const nonce=await ads.offer(owner,...ids,state)
  assert.ok(nonce)
  const account={id:"42",businessId,name:"Example",currency:"USD",timezone:"Asia/Tbilisi",status:1}
  assert.ok(await ads.bind(owner,...ids,nonce,account))
  const link=()=>ads.connection(owner,...ids)
  return {pool,open,strategyId,link,fb,page}
}

test("growth inquiry is optional and saved once across concurrent workers; a fresh answer is read only",database,async t=>{
  const {pool,open,strategyId,link}=await setup(t)
  const empty=await open()
  assert.ok(empty?.propose)
  assert.equal(await empty.save(),false)
  const desks=await Promise.all([open(),open()])
  const saves=await Promise.all(desks.map(async desk=>{
    assert.ok(desk?.propose)
    desk.propose(inquiry)
    return desk.save()
  }))
  assert.equal(saves.filter(Boolean).length,1)
  const request=(await link())?.research
  assert.ok(request)
  assert.deepEqual(request,{...inquiry,id:request.id,strategyId,createdAt:request.createdAt})
  const pending=await open()
  assert.ok(pending)
  assert.equal(pending.propose,undefined)
  assert.equal(await pending.save(),false)
  const evidence={country:"GE",ageMin:18,source:"Meta",checkedAt:new Date().toISOString(),
    metric:"monthly_active_people",placement:"unspecified",advantageAudienceRequested:false,
    searches:[{term:"Tractor",interests:["Tractor (vehicles)"],status:"matched"}],
    estimates:inquiry.plan.groups.map((g,i)=>({...g,status:"ready",lower:i?10:100,upper:i?20:200}))}
  await pool.query("UPDATE ad_connections SET audience_research=$1",[{...request,evidence}])
  const answered=await open()
  assert.ok(answered)
  assert.equal(answered.propose,undefined)
  assert.deepEqual(answered.evidence,evidence)
  assert.equal(await answered.save(),false)
  assert.deepEqual((await link())?.research,{...request,evidence})

  const createdAt=new Date(Date.now()-8*86400000).toISOString()
  await pool.query("UPDATE ad_connections SET audience_research=$1",[{...request,createdAt}])
  await pool.query(`UPDATE social_strategies SET status='approved',payload=payload||'{"studioReverted":false}'::jsonb`)
  const next=await open()
  assert.ok(next?.propose)
  assert.equal(next.evidence,undefined)
  next.propose(inquiry)
  assert.ok(await next.save())
  const replacement=(await link())?.research
  assert.ok(replacement)
  assert.notEqual(replacement.id,request.id)
})

test("a stale growth worker cannot write through a revised ad connection or a detached page",database,async t=>{
  const {pool,open,link,fb,page}=await setup(t)
  const stale=await open()
  assert.ok(stale?.propose)
  stale.propose(inquiry)
  await pool.query("UPDATE ad_connections SET revision=$1",[randomUUID()])
  assert.equal(await stale.save(),false)
  assert.equal((await link())?.research,undefined)
  const detached=await open()
  assert.ok(detached?.propose)
  detached.propose(inquiry)
  assert.ok(await fb.disconnect(owner,page.id))
  assert.equal(await detached.save(),false)
  assert.equal(await open(),undefined)
})

test("saving rechecks strategy status, studio reversal, tenant and brand even if the desk was authorized",database,async t=>{
  const {pool,open,strategyId}=await setup(t)
  assert.equal(await researchDesk(pool,"other","brand",strategyId),undefined)
  assert.equal(await researchDesk(pool,"owner","second",strategyId),undefined)
  for(const change of [
    "status='queued'","status='running'","status='failed'","status='superseded'",
    `payload=payload||'{"studioReverted":true}'::jsonb`,"owner_user_id='other'","brand_id='second'",
  ]){
    const desk=await open()
    assert.ok(desk?.propose)
    desk.propose(inquiry)
    await pool.query("UPDATE social_strategies SET "+change)
    assert.equal(await desk.save(),false,change)
    await pool.query(`UPDATE social_strategies SET status='proposed',owner_user_id='owner',
      brand_id='brand',payload=payload-'studioReverted'`)
  }
  assert.equal((await pool.query("SELECT audience_research FROM ad_connections")).rows[0].audience_research,null)
})

test("a valid connected account outside the research pilot cannot create inquiries",database,async t=>{
  const {open,link}=await setup(t,"23")
  assert.ok(await link())
  assert.equal(await open(),undefined)
})
