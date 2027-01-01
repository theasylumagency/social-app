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

const account = {id:"99999999999999992078",name:"Example",currency:"USD",timezone:"Asia/Tbilisi",status:1,businessId:page.businessId}
const ids = [page.id,page.businessId] as const
async function offer(ads:AdAttempts,scope=owner,pageId=page.id) {
  const state=await ads.start(scope,pageId,page.businessId)
  assert.equal(await ads.consume(scope,state,pageId,page.businessId),true)
  const nonce=await ads.offer(scope,pageId,page.businessId,state)
  assert.ok(nonce)
  assert.match(nonce,/^[\w-]{43}$/)
  return nonce
}

test("a confirmed selection survives a new login and process, holds no profile authority and requires a fresh exact recheck",database,async t=>{
  const {pool,fb,connect,ads,start,consume}=await setup(t)
  await connect()
  const state=await start()
  assert.equal(await ads.offer(owner,...ids,state),null)
  assert.ok(await consume(state))
  assert.equal(await ads.offer(otherLogin,...ids,state),null)
  const replica=new AdAttempts(pool)
  const offers=await Promise.all([ads.offer(owner,...ids,state),replica.offer(owner,...ids,state)])
  const nonce=offers.find(Boolean)
  assert.ok(nonce)
  assert.equal(offers.filter(Boolean).length,1)
  assert.equal(await ads.offer(owner,...ids,state),null)
  const receipt=(await pool.query(`SELECT * FROM facebook_authorizations WHERE phase='binding' AND ad_attempt`)).rows[0]
  assert.deepEqual(receipt.state_hash,digest(nonce))
  for(const key of ["ciphertext","choice_hash","iv","tag"])assert.equal(receipt[key],null)
  assert.equal(await ads.connection(owner,...ids),null)
  assert.equal(await ads.bind(otherLogin,...ids,nonce,account),false)
  assert.equal(await ads.bind(owner,"88",page.businessId,nonce,account),false)
  assert.equal(await ads.bind(owner,page.id,"88",nonce,account),false)
  for(const invalid of [{id:"1.1"},{status:2},{name:" "},{currency:"usd"},{timezone:" "},{businessId:null},{businessId:"22"}]){
    assert.equal(await ads.bind(owner,...ids,nonce,{...account,...invalid}),false)
  }
  const raw={...account,businessName:"Excluded business name",token:"not-an-ad-credential"}
  const race=await Promise.all([ads.bind(owner,...ids,nonce,raw),replica.bind(owner,...ids,nonce,raw)])
  assert.equal(race.filter(Boolean).length,1)
  assert.equal(await ads.cancel(owner,...ids,nonce),false)
  const result=await replica.connection(otherLogin,...ids)
  assert.ok(result)
  const {connectedAt,revision,...selected}=result
  assert.deepEqual(selected,account)
  assert.equal(new Date(connectedAt).toISOString(),connectedAt)
  const row=(await pool.query("SELECT * FROM ad_connections")).rows[0]
  assert.deepEqual(Object.keys(row).sort(),["account_id","business_id","connected_at","currency","name","page_id","revision","space","status","timezone"])
  assert.equal(row.account_id,account.id)
  assert.doesNotMatch(JSON.stringify(row),/not-an-ad-credential|Excluded business name/)
  assert.equal(await replica.connection({...owner,review:true},...ids),null)
  assert.equal(await replica.connection({...owner,brandId:"sibling"},...ids),null)
  assert.equal(await replica.connection({...owner,sessionId:"other-login"},...ids),null)
  assert.equal(await replica.connection(owner,page.id,"88"),null)
  const recheck=await offer(ads,otherLogin)
  const changed={...account,id:"9"}
  assert.equal(await ads.bind(otherLogin,...ids,recheck,changed),false)
  assert.equal(await ads.recheck(otherLogin,...ids,recheck,revision,changed),false)
  assert.equal(await ads.recheck(otherLogin,...ids,recheck,revision,{...account,status:2}),false)
  assert.equal(await ads.recheck(otherLogin,...ids,recheck,"wrong",account),false)
  assert.deepEqual(await ads.connection(owner,...ids),result)
  const updated={...account,name:"Updated",currency:"EUR",timezone:"Europe/Rome"}
  assert.ok(await replica.recheck(otherLogin,...ids,recheck,revision,updated))
  assert.equal(await ads.recheck(otherLogin,...ids,recheck,revision,account),false)
  const refreshed=await ads.connection(owner,...ids)
  assert.ok(refreshed)
  assert.deepEqual(refreshed,{...updated,revision,connectedAt:refreshed.connectedAt})
  assert.ok(refreshed.connectedAt>=connectedAt)
  assert.equal((await fb.connection(owner))?.token,"test-page")
})

test("cancel, expiry and supersession retire only the intended ad receipt",database,async t=>{
  const {pool,ads,connect,start,consume}=await setup(t)
  await connect()
  const aborted=await offer(ads)
  assert.equal(await ads.cancel(otherLogin,...ids,aborted),false)
  assert.ok(await ads.cancel(owner,...ids,aborted))
  assert.equal(await ads.cancel(owner,...ids,aborted),false)
  assert.equal(await ads.bind(owner,...ids,aborted,account),false)
  const state=await start()
  assert.ok(await consume(state))
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE state_hash=$1",[digest(state)])
  assert.equal(await ads.offer(owner,...ids,state),null)
  const expired=await offer(ads)
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE state_hash=$1",[digest(expired)])
  assert.equal(await ads.bind(owner,...ids,expired,account),false)
  const superseded=await offer(ads)
  const other=await offer(ads,otherLogin)
  const callback=await start()
  assert.ok(await consume(callback))
  const latest=await start()
  assert.equal(await ads.bind(owner,...ids,superseded,account),false)
  assert.equal(await ads.offer(owner,...ids,callback),null)
  assert.ok(await ads.bind(otherLogin,...ids,other,account))
  assert.equal(await consume(latest),false)
})

test("unlink preserves Facebook, invalidates all ad receipts and cannot replay against a new revision",database,async t=>{
  const {pool,connect,ads,fb,start,consume}=await setup(t)
  await connect()
  assert.ok(await ads.bind(owner,...ids,await offer(ads),account))
  const link=await ads.connection(owner,...ids)
  assert.ok(link)
  const nonce=await offer(ads,otherLogin)
  const original=await fb.start(owner)
  const exchange=await start()
  assert.ok(await consume(exchange))
  assert.equal(await ads.disconnect({...owner,sessionId:"other-login"},...ids,link.revision),false)
  assert.equal(await ads.disconnect(otherLogin,...ids,"invalid"),false)
  assert.ok(await ads.disconnect(otherLogin,...ids,link.revision))
  assert.equal(await ads.connection(owner,...ids),null)
  assert.equal(await ads.bind(otherLogin,...ids,nonce,account),false)
  assert.equal(await ads.offer(owner,...ids,exchange),null)
  assert.ok(await fb.consume(owner,original))
  assert.equal((await fb.connection(owner))?.token,"test-page")
  assert.ok(await ads.bind(owner,...ids,await offer(ads),account))
  const fresh=await ads.connection(owner,...ids)
  assert.ok(fresh)
  assert.notEqual(fresh.revision,link.revision)
  assert.equal(await ads.disconnect(owner,...ids,link.revision),false)
  assert.deepEqual(await ads.connection(owner,...ids),fresh)
  await pool.query("UPDATE brand_profiles SET archived=true")
  assert.equal(await ads.connection(owner,...ids),null)
  assert.equal(await ads.disconnect(owner,...ids,fresh.revision),false)
  await pool.query(`UPDATE brand_profiles SET archived=false; UPDATE auth_session SET "expiresAt"=now() WHERE id='login'`)
  assert.equal(await ads.connection(owner,...ids),null)
  assert.equal(await ads.disconnect(owner,...ids,fresh.revision),false)
  assert.deepEqual(await ads.connection(otherLogin,...ids),fresh)
})

test("a Page renewal invalidates outstanding offers but preserves the choice, and a later reconnect never revives it",database,async t=>{
  const {pool,connect,ads,fb,start,consume}=await setup(t)
  await connect()
  const first=await start()
  assert.ok(await consume(first))
  await connect()
  assert.equal(await ads.offer(owner,...ids,first),null)
  assert.ok(await ads.bind(owner,...ids,await offer(ads),account))
  const link=await ads.connection(owner,...ids)
  assert.ok(link)
  const pending=await offer(ads)
  await connect()
  assert.deepEqual(await ads.connection(owner,...ids),link)
  assert.equal(await ads.recheck(owner,...ids,pending,link.revision,account),false)
  const nonce=await offer(ads)
  const exchange=await ads.start(otherLogin,...ids)
  assert.ok(await ads.consume(otherLogin,exchange,...ids))
  assert.ok(await fb.disconnect(owner,page.id))
  assert.equal((await pool.query("SELECT 1 FROM ad_connections")).rowCount,0)
  await connect()
  assert.equal(await ads.connection(owner,...ids),null)
  assert.equal(await ads.offer(otherLogin,...ids,exchange),null)
  assert.equal(await ads.bind(owner,...ids,nonce,account),false)
  assert.ok(await ads.bind(owner,...ids,await offer(ads),account))
  await pool.query(`UPDATE facebook_spaces SET page=jsonb_set(page,'{businessId}','"42"')`)
  assert.equal((await pool.query("SELECT 1 FROM ad_connections")).rowCount,0)
})

test("separate brands in one portfolio can choose the same account without sharing the link or unlink authority",database,async t=>{
  const {pool,connect,ads,fb}=await setup(t)
  const sibling={...owner,brandId:"sibling"}
  const next={...page,id:"21",name:"Sibling"}
  await pool.query("INSERT INTO brands(id,workspace_id,created_at) SELECT 'sibling',workspace_id,now() FROM brands WHERE id='brand'")
  await connect()
  assert.ok(await ads.bind(owner,...ids,await offer(ads),account))
  const state=await fb.start(sibling)
  assert.ok(await fb.consume(sibling,state))
  const choice=await fb.select(sibling,"sibling-user")
  await fb.take(sibling,choice)
  await fb.bind(sibling,{page:next,token:"sibling-token"})
  const nonce=await offer(ads,sibling,next.id)
  assert.equal(await ads.bind(owner,...ids,nonce,account),false)
  assert.ok(await ads.bind(sibling,next.id,next.businessId,nonce,account))
  const first=await ads.connection(owner,...ids)
  const second=await ads.connection(sibling,next.id,next.businessId)
  assert.ok(first&&second)
  assert.notEqual(first.revision,second.revision)
  assert.equal(await ads.disconnect(owner,...ids,second.revision),false)
  assert.ok(await ads.disconnect(owner,...ids,first.revision))
  assert.deepEqual(await ads.connection(sibling,next.id,next.businessId),second)
  await pool.query("DELETE FROM facebook_spaces WHERE brand_id='sibling'")
  assert.equal((await pool.query("SELECT 1 FROM ad_connections")).rowCount,0)
})
