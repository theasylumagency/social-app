import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import test, { type TestContext } from "node:test"
import { publishingIdle } from "../src/infrastructure/postgres/studio-publishing-guard"
import { PostgresSocialPublishStore } from "../src/infrastructure/postgres/social-publish-store"
import { PostgresSocialReconciliationStore } from "../src/infrastructure/postgres/social-reconciliation-store"
import { reconcileSocialContentPublish } from "../src/application/publishing/run-publish-reconciliation"
import { createIsoDateTime } from "../src/core/domain/primitives"
import { attempt, prepareSchedule, socialDeliveryFixture, unknownResult } from "./social-delivery-fixture"

async function fixture(t: TestContext) {
  const {pool}=await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO brands(id,created_at,workspace_id)
    SELECT 'second',now(),workspace_id FROM brands WHERE id='brand'`)
  async function idle(brand="brand",owner="owner") {
    const db=await pool.connect()
    try {
      await db.query("BEGIN READ ONLY")
      return await publishingIdle(db,owner,brand)
    } finally {
      await db.query("ROLLBACK")
      db.release()
    }
  }
  return {pool,idle}
}

test("read-only cycle guard checks ownership and native Facebook receipts even after disconnect",async t=>{
  const {pool,idle}=await fixture(t)
  assert.equal(await idle(),true)
  assert.equal(await idle("missing"),false)
  assert.equal(await idle("brand","other"),false)
  const space=randomBytes(32)
  await pool.query("INSERT INTO facebook_spaces(space,owner_id,brand_id) VALUES ($1,'owner','brand')",[space])
  await pool.query(`INSERT INTO facebook_posts(id,space,page,message,content_hash,scheduled_at)
    VALUES(gen_random_uuid(),$1,'{"id":"17","name":"example","businessId":"8","businessName":"test"}','preview',$2,now()+interval '1 day')`,
    [space,randomBytes(32)])
  assert.equal(await idle(),true,"an unsubmitted Facebook preview never went to Meta")
  for(const state of ["sending","unknown","rejected","scheduled","published"]){
    await pool.query(`UPDATE facebook_posts SET status=$1,claimed_at=now(),
      post_id=CASE WHEN $1 IN ('scheduled','published') THEN '17_15' END,
      published_at=CASE WHEN $1='published' THEN now() END`,[state])
    assert.equal(await idle(),["published","rejected"].includes(state),state)
    assert.equal(await idle("second"),true)
  }
  await pool.query("INSERT INTO brand_profiles(brand_id,name,archived) VALUES('brand','test',true)")
  assert.equal(await idle(),false)
})

test("scheduled draft on either direct channel and all in-flight states block only that brand",async t=>{
  const {pool,idle}=await fixture(t)
  const video=randomUUID()
  await pool.query(`INSERT INTO brand_videos(id,owner_id,brand_id,title,content,seconds,audio,ai_generated)
    VALUES ($1,'owner','brand','test',$2,4,false,false)`,[video,Buffer.from("movie")])
  for(const channel of ["instagram","facebook"]){
    const id=randomUUID()
    await pool.query(`INSERT INTO direct_channel_jobs(id,owner_id,brand_id,channel,destination_id,label,kind,caption,source_video,fingerprint)
      VALUES ($1,'owner','brand',$2,'15','test','reel','',$3,$4)`,[id,channel,video,randomBytes(32)])
    assert.equal(await idle(),true)
    await pool.query("UPDATE direct_channel_jobs SET scheduled_at=now(),next_check_at=now() WHERE id=$1",[id])
    assert.equal(await idle(),false)
    assert.equal(await idle("second"),true)
    await pool.query("UPDATE direct_channel_jobs SET scheduled_at=NULL,next_check_at=NULL WHERE id=$1",[id])
    assert.equal(await idle(),true)
    for(const state of ["preparing","waiting","publishing","processing","unknown","failed","published"]){
      await pool.query(`UPDATE direct_channel_jobs SET state=$2,approved_at=now(),media_id=CASE WHEN $2='published' THEN '2' END WHERE id=$1`,[id,state])
      assert.equal(await idle(),["failed","published"].includes(state),channel+" "+state)
    }
  }
})

test("a provider cancellation never conceals an unresolved dispatch, including inconclusive reconciliation",async t=>{
  const {pool,idle}=await fixture(t)
  const a=attempt("uncertain")
  await prepareSchedule(pool,a)
  assert.equal(await idle(),false)
  assert.equal(await idle("second"),true)
  const store=new PostgresSocialPublishStore(pool)
  await store.claimAttempt(a)
  await store.transition(a.id,["prepared"],"dispatchStarted")
  await pool.query(`INSERT INTO social_content_schedule_events(id,schedule_id,revision,event_type,actor_user_id,occurred_at)
    VALUES('cancel',$1,1,'cancelled','owner',now())`,[a.scheduleId])
  assert.equal(await idle(),false)
  await store.recordResult(unknownResult(a))
  assert.equal(await idle(),false)
  const rec=new PostgresSocialReconciliationStore(pool)
  const correlation=await rec.findCorrelation({provider:"zernio",attemptId:a.id})
  assert.ok(correlation)
  await reconcileSocialContentPublish({correlation,reconciliationId:"waiting",checkedAt:createIsoDateTime("2026-09-09T12:02:00Z"),
    outcome:{status:"inconclusive",reasonCode:"waiting"},retryPolicy:{maxAttempts:3}},rec)
  assert.equal(await idle(),false)
  await reconcileSocialContentPublish({correlation,reconciliationId:"found",checkedAt:createIsoDateTime("2026-09-09T12:03:00Z"),
    outcome:{status:"publicationFound",providerPublicationRef:"verified",publishedAt:createIsoDateTime("2026-09-09T12:02:30Z")},
    retryPolicy:{maxAttempts:3}},rec)
  assert.equal(await idle(),true)
})

test("retryable schedules remain live, permanent failures and explicitly cancelled queued posts do not",async t=>{
  const {pool,idle}=await fixture(t)
  const a=attempt("queued")
  await prepareSchedule(pool,a)
  await pool.query(`INSERT INTO social_content_schedule_events(id,schedule_id,revision,event_type,actor_user_id,occurred_at,publish_at)
    VALUES('move',$1,1,'rescheduled','owner',now(),now()+interval '1 week')`,[a.scheduleId])
  assert.equal(await idle(),false)
  await pool.query(`INSERT INTO social_content_schedule_events(id,schedule_id,revision,event_type,actor_user_id,occurred_at)
    VALUES('cancel',$1,2,'cancelled','owner',now())`,[a.scheduleId])
  assert.equal(await idle(),true)
  const store=new PostgresSocialPublishStore(pool)
  const b=attempt("unavailable")
  await prepareSchedule(pool,b)
  await store.claimAttempt(b)
  await store.recordResult({...unknownResult(b),status:"retryableFailure",errorCode:"unavailable"})
  assert.equal(await idle(),false)
  const next={...b,attemptNumber:2,id:attempt("again").id}
  await store.claimAttempt(next)
  await store.recordResult({...unknownResult(next),status:"permanentFailure",errorCode:"invalid"})
  assert.equal(await idle(),true)
})
