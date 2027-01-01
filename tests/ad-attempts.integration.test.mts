import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import test, { type TestContext } from "node:test"
import { AdAttempts } from "../src/infrastructure/postgres/ad-attempts"
import { FacebookStore } from "../src/infrastructure/postgres/facebook-store"
import { socialDeliveryFixture } from "./social-delivery-fixture"

const database = {skip:!process.env.DATABASE_URL}
const owner = {ownerId:"owner",brandId:"brand",sessionId:"login",review:false}
const otherLogin = {...owner,sessionId:"second"}
const page = {id:"17",businessId:"23",name:"Example",businessName:"Business"}
const digest = (text:string) => createHash("sha256").update(text).digest()

async function setup(t:TestContext) {
  const {pool} = await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('other','Other','other@example.test',true);
    INSERT INTO auth_session(id,"userId",token,"updatedAt","expiresAt") VALUES
      ('login','owner','first-session',now(),now()+interval '1 day'),
      ('second','owner','second-session',now(),now()+interval '1 day'),
      ('other-login','other','third-session',now(),now()+interval '1 day');
    INSERT INTO brand_profiles(brand_id,name) VALUES ('brand','Example')`)
  const fb = new FacebookStore(pool,randomBytes(32).toString("base64"),true)
  async function connect() {
    const state = await fb.start(owner)
    assert.equal(await fb.consume(owner,state),true)
    const choice = await fb.select(owner,"test-user")
    assert.equal(await fb.take(owner,choice),"test-user")
    await fb.bind(owner,{page,token:"test-page"})
  }
  const ads = new AdAttempts(pool)
  const start = () => ads.start(owner,page.id,page.businessId)
  const resolve = (state:string) => ads.resolve(state,owner.sessionId,owner.ownerId)
  const consume = (state:string) => ads.consume(owner,state,page.id,page.businessId)
  return {pool,fb,connect,ads,start,resolve,consume}
}

test("ad discovery requires a linked Facebook Page and consumes one credential-free receipt across replicas",database,async t=>{
  const {pool,fb,connect,ads,start,resolve,consume} = await setup(t)
  await assert.rejects(start())
  assert.equal((await pool.query("SELECT 1 FROM facebook_spaces")).rowCount,0)
  await connect()
  await assert.rejects(ads.start(owner,"99",page.businessId))
  await assert.rejects(ads.start(owner,page.id,"98"))
  await assert.rejects(ads.start({...owner,review:true},page.id,page.businessId))
  const state = await start()
  assert.match(state,/^ad_[\w-]{40}$/)
  const row = (await pool.query(`SELECT *,extract(epoch FROM (expires_at-created_at))::int AS ttl
    FROM facebook_authorizations WHERE phase='pending'`)).rows[0]
  assert.deepEqual(row.state_hash,digest(state))
  assert.deepEqual(row.session_hash,digest("ads_read:"+owner.sessionId))
  assert.equal(row.ttl,600)
  for (const column of ["ciphertext","choice_hash","iv","tag"]) assert.equal(row[column],null)
  for (const invalid of [state+"0",state.replace("ad_","ig_"),state.replace("ad_","fb_"),""]) {
    assert.equal(await resolve(invalid),null)
    assert.equal(await consume(invalid),false)
  }
  assert.equal(await ads.resolve(state,otherLogin.sessionId,owner.ownerId),null)
  assert.equal(await ads.resolve(state,owner.sessionId,"other"),null)
  assert.equal(await ads.resolve(state,"other-login","other"),null)
  for (const scope of [otherLogin,{...owner,review:true},{...owner,ownerId:"other"},{...owner,brandId:"other"}]) {
    assert.equal(await ads.consume(scope,state,page.id,page.businessId),false)
  }
  assert.equal(await ads.consume(owner,state,"99",page.businessId),false)
  assert.equal(await ads.consume(owner,state,page.id,"98"),false)
  assert.equal(await resolve(state),owner.brandId)
  const second = new AdAttempts(pool)
  const raced = await Promise.all([consume(state),second.consume(owner,state,page.id,page.businessId)])
  assert.equal(raced.filter(Boolean).length,1)
  assert.equal(await resolve(state),null)
  assert.equal(await consume(state),false)
  assert.equal((await fb.connection(owner))?.token,"test-page")
})

test("ad discovery supersedes only the same login's ads state and leaves the Facebook flow intact",database,async t=>{
  const {fb,connect,ads,start,resolve,consume} = await setup(t)
  await connect()
  const prior = await start()
  const facebook = await fb.start(owner)
  assert.equal(await resolve(prior),owner.brandId)
  const other = await ads.start(otherLogin,page.id,page.businessId)
  const current = await start()
  assert.equal(await consume(prior),false)
  assert.equal(await resolve(facebook),null)
  assert.equal(await consume(facebook),false)
  assert.equal(await fb.consume(owner,current),false)
  assert.equal(await fb.consume(owner,facebook),true)
  assert.equal(await ads.consume(otherLogin,other,page.id,page.businessId),true)
  assert.equal(await consume(current),true)
  const choice = await fb.select(owner,"test-user")
  const pending = await start()
  assert.equal(await fb.take(owner,choice),"test-user")
  await fb.bind(owner,{page,token:"renewed"})
  assert.equal(await resolve(pending),null)
  assert.equal(await consume(pending),false)
  const beforeDisconnect = await start()
  assert.equal(await fb.disconnect(owner,page.id),true)
  await connect()
  assert.equal(await consume(beforeDisconnect),false)
})

test("expired states, archived brands, changed owners and expired logins cannot authorize ad reads",database,async t=>{
  const {pool,connect,start,resolve,consume} = await setup(t)
  await connect()
  const expired = await start()
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE state_hash=$1",[digest(expired)])
  assert.equal(await resolve(expired),null)
  assert.equal(await consume(expired),false)
  const state = await start()
  const denied = async()=>{
    assert.equal(await resolve(state),null)
    assert.equal(await consume(state),false)
    await assert.rejects(start())
  }
  await pool.query("UPDATE brand_profiles SET archived=true")
  await denied()
  await pool.query(`UPDATE brand_profiles SET archived=false; UPDATE auth_user SET "emailVerified"=false WHERE id='owner'`)
  await denied()
  await pool.query(`UPDATE auth_user SET "emailVerified"=true; UPDATE workspaces SET owner_user_id='other'`)
  await denied()
  await pool.query(`UPDATE workspaces SET owner_user_id='owner'; UPDATE auth_session SET "expiresAt"=now() WHERE id='login'`)
  await denied()
})
