import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import { MetaTrialStore, type TrialScope } from "../src/infrastructure/postgres/meta-trial-store"

const database = { skip: !process.env.DATABASE_URL }
const hash = (s: string) => createHash("sha256").update(s).digest()
const user = { ownerId: "alice", sessionId: "session-a", brandId: "a1" }
const otherSession = { ...user, sessionId: "session-2" }
const otherBrand = { ...user, brandId: "a2" }
const stranger = { ownerId: "bob", sessionId: "session-b", brandId: "b1" }
const token = "fake-user-credential-only"

async function setup(t: TestContext) {
  const schema = "trial_" + randomUUID().replaceAll("-", "")
  const db = new Pool({ connectionString: process.env.DATABASE_URL })
  await db.query("CREATE SCHEMA " + schema)
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set("options", "-c search_path=" + schema)
  const pool = new Pool({ connectionString: url.href })
  t.after(async () => { await pool.end(); await db.query("DROP SCHEMA " + schema + " CASCADE"); await db.end() })
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema)
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, dir), "utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
      ('alice','Alice','alice@example.test',true),('bob','Bob','bob@example.test',true);
    INSERT INTO auth_session(id,"userId",token,"updatedAt","expiresAt") VALUES
      ('session-a','alice','s1',now(),now()+interval '1 day'),
      ('session-2','alice','s2',now(),now()+interval '1 day'),
      ('session-b','bob','s3',now(),now()+interval '1 day');
    INSERT INTO workspaces(id,owner_user_id) VALUES ('a','alice'),('b','bob');
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('a1','a',now()),('a2','a',now()),('b1','b',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('a1','First')`)
  const key = randomBytes(32).toString("base64")
  const store = new MetaTrialStore(pool, key)
  const exchange = async (scope: TrialScope = user) => {
    const state = await store.start(scope)
    const receipt = await store.consume(scope.ownerId, scope.sessionId, state)
    assert.ok(receipt)
    return receipt
  }
  return { pool, key, store, exchange }
}

test("Direct Meta trial is single-use across concurrent requests and never becomes a publishing connection", database, async t => {
  const { pool, store, key } = await setup(t)
  const next = new MetaTrialStore(pool, key)
  const state = await store.start(user)
  assert.match(state, /^[a-zA-Z0-9_-]{43}$/)
  const attempt = (await pool.query("SELECT * FROM meta_trial_attempts")).rows[0]
  assert.deepEqual(attempt.state_hash, hash(state))
  assert.deepEqual(attempt.session_hash, hash(user.sessionId))
  for (const s of [otherSession, stranger]) assert.equal(await store.consume(s.ownerId, s.sessionId, state), null)
  const calls = await Promise.all(Array.from({ length: 4 }, () => next.consume(user.ownerId, user.sessionId, state)))
  assert.equal(calls.filter(Boolean).length, 1)
  const scope = calls.find(s => s !== null)!
  assert.deepEqual(scope, user)
  assert.ok(Object.isFrozen(scope))
  await assert.rejects(next.save({ ...scope }, token))
  const id = await next.save(scope, token)
  await assert.rejects(next.save(scope, token))
  assert.notEqual(state, id)
  const selection = (await pool.query("SELECT * FROM meta_trial_selections")).rows[0]
  assert.deepEqual(selection.id_hash, hash(id))
  assert.equal(selection.ciphertext.includes(Buffer.from(token)), false)
  for (const s of [otherSession, otherBrand, stranger]) {
    assert.equal(await store.peek(s, id), null)
    assert.equal(await store.take(s, id), null)
  }
  assert.equal(await store.peek(user, id), token)
  assert.equal(await next.peek(user, id), token)
  const redeemed = await Promise.all([store.take(user, id), next.take(user, id), store.take(user, id)])
  assert.deepEqual(redeemed.filter(Boolean), [token])
  assert.equal(await store.peek(user, id), null)
  assert.equal((await pool.query("SELECT * FROM meta_trial_selections")).rowCount, 0)
  assert.equal((await pool.query("SELECT * FROM social_provider_account_bindings")).rowCount, 0)
})

test("Direct Meta trial rejects revoked ownership, invalid sessions and archived brands at each step", database, async t => {
  const { pool, store, exchange } = await setup(t)
  await assert.rejects(store.start({ ...stranger, brandId: user.brandId }))
  await assert.rejects(store.start({ ...user, sessionId: stranger.sessionId }))
  const state = await store.start(user)
  const receipt = await exchange()
  const id = await store.save(await exchange(), token)
  await pool.query("UPDATE brands SET workspace_id='b' WHERE id='a1'")
  assert.equal(await store.consume(user.ownerId, user.sessionId, state), null)
  await assert.rejects(store.save(receipt, token))
  assert.equal(await store.take(user, id), null)
  await pool.query("UPDATE brands SET workspace_id='a' WHERE id='a1'; UPDATE brand_profiles SET archived=true")
  await assert.rejects(store.start(user))
  assert.equal(await store.peek(user, id), null)
  await pool.query(`UPDATE brand_profiles SET archived=false; UPDATE auth_user SET "emailVerified"=false WHERE id='alice'`)
  await assert.rejects(store.start(user))
  assert.equal(await store.peek(user, id), null)
  await pool.query(`UPDATE auth_user SET "emailVerified"=true; UPDATE auth_session SET "expiresAt"=now() WHERE id='session-a'`)
  await assert.rejects(store.start(user))
  assert.equal(await store.consume(user.ownerId, user.sessionId, state), null)
  assert.equal(await store.take(user, id), null)
})

test("Direct Meta trial enforces expiration even without cleanup and preserves the selection window of late callbacks", database, async t => {
  const { pool, store, exchange } = await setup(t)
  const state = await store.start(user)
  await pool.query("UPDATE meta_trial_attempts SET created_at=now()-interval '11 minutes'")
  assert.equal(await store.consume(user.ownerId, user.sessionId, state), null)
  assert.equal(await store.purge(), 1)
  const receipt = await exchange()
  await pool.query("UPDATE meta_trial_attempts SET consumed_at=now()-interval '2 minutes'")
  await assert.rejects(store.save(receipt, token))
  const id = await store.save(await exchange(), token)
  await pool.query("UPDATE meta_trial_attempts SET created_at=now()-interval '10 minutes'")
  assert.equal(await store.purge(), 0)
  assert.equal(await store.peek(user, id), token)
  await pool.query("UPDATE meta_trial_selections SET expires_at=now()")
  assert.equal(await store.peek(user, id), null)
  assert.equal(await store.take(user, id), null)
  assert.equal(await store.purge(), 1)
  assert.equal(await store.purge(), 0)
})

test("Direct Meta trial prevents cross-request token substitution, rejects malformed inputs and bounds concurrent starts", database, async t => {
  const { pool, store, exchange } = await setup(t)
  assert.throws(() => new MetaTrialStore(pool, "bad"))
  await assert.rejects(store.save(await exchange(), "x".repeat(8193)))
  const id = await store.save(await exchange(), token)
  assert.equal(await new MetaTrialStore(pool, randomBytes(32).toString("base64")).peek(user, id), null)
  const swapped = randomBytes(32).toString("base64url")
  await pool.query("UPDATE meta_trial_selections SET id_hash=$1", [hash(swapped)])
  assert.equal(await store.take(user, swapped), null)
  const starts = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => store.start(i % 2 ? user : otherBrand)))
  assert.equal(starts.filter(v => v.status === "fulfilled").length, 4)
  await assert.rejects(store.start(user), /rate limited/)
  assert.ok(await store.start(stranger))
})

import { metaPilot, matchesCurrentPage, metaOrigin, callbackPath, trialPath } from "../src/infrastructure/meta/pilot"
import { metaTrialRequest } from "../src/infrastructure/web/meta-trial"
import { createMetaClient } from "../src/infrastructure/meta/graph"

const config = {
  NODE_ENV:"production", META_TRIAL_ENABLED:"true", BETTER_AUTH_URL:metaOrigin, BILLING_MODE:"flitt-sandbox",
  META_TRIAL_OWNER_ID:user.ownerId,META_TRIAL_BRAND_ID:user.brandId,META_TRIAL_PAGE_ID:"123456",
  META_TRIAL_KEY:randomBytes(32).toString("base64"), META_APP_SECRET:"0".repeat(32),
} as const

test("Pilot unavailable by default and incompatible with publishing, unpinned hosts or shared keys",()=>{
  assert.ok(metaPilot(config))
  for(const pair of [{META_TRIAL_ENABLED:"false"},{META_TRIAL_KEY:"bad"},{META_TRIAL_PAGE_ID:"0"},
    {BETTER_AUTH_URL:metaOrigin+".invalid"},{BILLING_MODE:"live"},{SOCIAL_PUBLISHING_ENABLED:"true"},
    {SOCIAL_CONNECTION_CONTEXT_KEY:config.META_TRIAL_KEY},{META_APP_SECRET:""}]){
    assert.equal(metaPilot({...config,...pair}),null)
  }
})

async function trial(t: TestContext) {
  const {pool,key}=await setup(t)
  await pool.query(`INSERT INTO social_provider_profiles(id,brand_id,provider,provider_profile_ref) VALUES('pr','a1','zernio','prof');
    INSERT INTO social_publishing_accounts(id,brand_id,channel,native_account_ref) VALUES('ac','a1','facebook','123456');
    INSERT INTO social_provider_account_bindings (id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,
      provider_account_ref,connection_status,can_publish) VALUES('bd','ac','a1','facebook','zernio','prof','acc','connected',true)`)
  const pilot=metaPilot({...config,META_TRIAL_KEY:key})!
  const account={user:{id:user.ownerId,emailVerified:true},session:{id:user.sessionId}}
  const calls:string[]=[]
  let grant=true
  let scopes=true
  const graph=createMetaClient(pilot.graph,async(input,init)=>{
    const req=new Request(input,init)
    const path=new URL(req.url).pathname.replace(/^\/v27\.0\//,"")
    calls.push(path)
    if(req.method==="POST"&&path==="oauth/access_token")return Response.json({access_token:token})
    assert.equal(req.method,"GET")
    if(path==="me/permissions")return Response.json({data:["pages_show_list","pages_read_engagement",
      ...(scopes?["business_management"]:[])].map(permission=>({permission,status:"granted"}))})
    if(path===pilot.graph.businessId+"/owned_pages")return Response.json({data:grant?[{id:"123456",name:"UNDA"}]:[]})
    if(path==="me/accounts")return Response.json({data:[{id:"99",name:"FOREIGN_PAGE",tasks:[]},
      ...(grant?[{id:"123456",name:"UNDA",tasks:["ANALYZE"]}]:[])]})
    if(path==="123456")return Response.json({id:"123456",access_token:"only-temporary-page"})
    if(path==="me"&&req.headers.get("authorization")==="Bearer only-temporary-page")return Response.json({id:"123456",name:"UNDA"})
    throw Error("unexpected operation")
  })
  const run=(path:string,body?:string,cookie="",origin=metaOrigin)=>metaTrialRequest(new Request(metaOrigin+path,{
    ...(body!==undefined?{method:"POST",body}:{}),headers:{cookie,origin,"content-type":"application/x-www-form-urlencoded"}
  }),{pilot,store:new MetaTrialStore(pool,key),graph,session:async()=>account,active:()=>matchesCurrentPage(pool,pilot)})
  const start=async()=>{
    const res=await run(trialPath,"action=start")
    const html=await res.text()
    assert.equal(res.status,200)
    assert.match(html,/www.facebook.com\/v27\.0\/dialog\/oauth/)
    assert.match(html,/config_id=1133523323058693/)
    const state=html.match(/state=([A-Za-z0-9_-]{43})/)?.[1]
    assert.ok(state)
    return callbackPath+"?state="+state
  }
  const login=async()=>{
    const path=await start()+"&code=single-use-code"
    const result=await run(path)
    assert.equal(result.status,303)
    assert.equal(result.headers.get("location"),metaOrigin+trialPath)
    assert.equal(result.headers.get("referrer-policy"),"no-referrer")
    const raw=result.headers.get("set-cookie")!
    assert.match(raw,/Secure; HttpOnly; SameSite=Lax/)
    const cookie=raw.split(";")[0]!
    assert.doesNotMatch(cookie,/single-use-code|fake-user|only-temporary/)
    return {cookie,id:cookie.split("=")[1]!,path}
  }
  return {pool,calls,run,start,login,account,revoke:()=>{grant=false},decline:()=>{scopes=false}}
}

const discoverySteps=["me/permissions","me/accounts","4568349533377368/owned_pages"]
test("Full direct HTTP/Graph trial confirms exactly the active Page once without changing Zernio",database,async t=>{
  const {pool,run,calls,login}=await trial(t)
  const initial=await pool.query("select * from social_provider_account_bindings")
  const {cookie,id,path}=await login()
  const view=await run(trialPath,undefined,cookie)
  assert.equal(view.headers.get("referrer-policy"),"same-origin")
  const html=await view.text()
  assert.ok(html.includes(id))
  assert.doesNotMatch(html,/FOREIGN_PAGE|single-use-code|fake-user|only-temporary/)
  assert.equal((await run(path)).headers.get("location"),metaOrigin+trialPath+"?issue=expired")
  assert.equal((await run(trialPath,"action=confirm&trial="+id+"&pageId=99",cookie)).status,400)
  const result=await run(trialPath,"action=confirm&trial="+id,cookie)
  const done=await result.text()
  assert.match(done,/პირდაპირი წვდომა დადასტურდა/)
  assert.doesNotMatch(done,/FOREIGN_PAGE|single-use-code|fake-user|only-temporary/)
  assert.match(result.headers.get("set-cookie")!,/Max-Age=0/)
  assert.equal((await run(trialPath,"action=confirm&trial="+id,cookie)).status,400)
  assert.deepEqual(calls,["oauth/access_token",...discoverySteps,...discoverySteps,"123456","me"])
  assert.deepEqual((await pool.query("select * from social_provider_account_bindings")).rows,initial.rows)
  assert.equal((await pool.query("select * from meta_trial_selections")).rowCount,0)
})

test("Access checks, callback denial, cross session and CSRF all fail before exchanging credentials",database,async t=>{
  const {account,run,calls,start,pool}=await trial(t)
  assert.equal((await run(trialPath,"action=start","","https://elsewhere.invalid")).status,403)
  assert.equal((await run(trialPath,"action=start&action=confirm")).status,400)
  assert.equal((await run(trialPath,"action=start"+"a".repeat(513))).status,400)
  const cb=await start()
  account.session.id=otherSession.sessionId
  assert.match((await run(cb+"&code=oops")).headers.get("location")!,/expired/)
  account.session.id=user.sessionId
  assert.match((await run(cb+"&code=oops&code=extra")).headers.get("location")!,/expired/)
  assert.match((await run(cb+"&error=access_denied&code=oops")).headers.get("location")!,/cancelled/)
  assert.match((await run(cb+"&code=oops")).headers.get("location")!,/expired/)
  account.user.id="bob"
  assert.equal((await run(trialPath)).status,404)
  account.user.id=user.ownerId
  await pool.query("update social_provider_account_bindings set connection_status='disconnected',can_publish=false")
  assert.equal((await run(trialPath)).status,404)
  assert.deepEqual(calls,[])
})

test("Cancel and missing Page remove tokens and never request a Page grant",database,async t=>{
  const {pool,run,calls,login,revoke}=await trial(t)
  const first=await login()
  assert.equal((await run(trialPath,"action=cancel&trial="+first.id,first.cookie)).status,200)
  const second=await login()
  revoke()
  const failure=await run(trialPath,undefined,second.cookie)
  assert.equal(failure.status,400)
  assert.doesNotMatch(await failure.text(),/FOREIGN_PAGE/)
  assert.equal((await pool.query("select * from meta_trial_selections")).rowCount,0)
  assert.deepEqual(calls,["oauth/access_token","oauth/access_token",...discoverySteps])
})

test("Business grant removed after preview cannot be reused or bypassed with the pinned ID",database,async t=>{
  const {pool,run,calls,login,decline}=await trial(t)
  const {cookie,id}=await login()
  assert.equal((await run(trialPath,undefined,cookie)).status,200)
  decline()
  const failure=await run(trialPath,"action=confirm&trial="+id,cookie)
  assert.equal(failure.status,400)
  assert.match(await failure.text(),/საჭირო ნებართვები არასრულია/)
  assert.deepEqual(calls,["oauth/access_token",...discoverySteps,"me/permissions"])
  assert.equal((await pool.query("select * from meta_trial_selections")).rowCount,0)
})
