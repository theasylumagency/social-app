import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import type { FBScope } from "../src/infrastructure/meta/facebook-types"
import { FacebookStore } from "../src/infrastructure/postgres/facebook-store"

const database = { skip: !process.env.DATABASE_URL }
const owner = {ownerId:"owner",brandId:"brand-a",sessionId:"session-a",review:false}
const next = {...owner,sessionId:"session-a2"}
const another = {...owner,brandId:"brand-c"}
const foreign = {ownerId:"foreign",brandId:"brand-b",sessionId:"session-b",review:false}
const review = {ownerId:"review",brandId:"review",sessionId:"c".repeat(64),review:true}
const page = {id:"151",name:"Sample",businessId:"25",businessName:"Sample business"}
const connection = {page,token:"mock-page-token-test-only"}
const userToken = "mock-user-token-test-only"
const result = {permalink:"https://www.facebook.com/151/posts/175",reactions:0,comments:3,shares:1,views:null,reach:null}
const asset = {bytes:Buffer.from([255,216,255,224,20,255,217]),mime:"image/jpeg"}

async function setup(t:TestContext){
  const schema="direct_"+randomUUID().replaceAll("-","")
  const db=new Pool({connectionString:process.env.DATABASE_URL})
  await db.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL, options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await db.query("DROP SCHEMA "+schema+" CASCADE");await db.end()})
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  const dir=new URL("../db/migrations/",import.meta.url)
  for(const name of (await readdir(dir)).filter(n=>n.endsWith(".sql")).sort()){
    await pool.query(await readFile(new URL(name,dir),"utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
    ('owner','Owner','a@example.test',true),('foreign','Foreign','b@example.test',true);
    INSERT INTO auth_session(id,"userId",token,"updatedAt","expiresAt") VALUES
    ('session-a','owner','sa',now(),now()+interval '1 day'),
    ('session-a2','owner','sa2',now(),now()+interval '1 day'),
    ('session-b','foreign','sb',now(),now()+interval '1 day');
    INSERT INTO workspaces(id,owner_user_id) VALUES ('a','owner'),('b','foreign');
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('brand-a','a',now()),('brand-b','b',now()),('brand-c','a',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('brand-a','First');`)
  const key=randomBytes(32).toString("base64")
  const store=new FacebookStore(pool,key)
  const choose=async(s:FBScope=owner)=>{
    const state=await store.start(s)
    assert.match(state,/^fb_[\w-]{40}$/)
    assert.equal(await store.consume(s,state),true)
    return store.select(s,userToken)
  }
  const connect=async(s:FBScope=owner,p=connection)=>{
    const choice=await choose(s)
    assert.equal(await store.take(s,choice),userToken)
    await store.bind(s,p)
    assert.deepEqual(await store.connection(s),p)
  }
  return {pool,key,store,choose,connect}
}

test("direct OAuth state and encrypted selection are single-use, scoped and durable across replicas",database,async t=>{
  const {pool,key,store}=await setup(t)
  const second=new FacebookStore(pool,key)
  const state=await store.start(owner)
  for(const scope of [foreign,next,another,review])assert.equal(await store.consume(scope,state),false)
  const attempts=await Promise.all([store.consume(owner,state),second.consume(owner,state)])
  assert.equal(attempts.filter(Boolean).length,1)
  const accepted=attempts[0]?store:second
  await assert.rejects(accepted.select({...owner},userToken))
  const choice=await accepted.select(owner,userToken)
  assert.match(choice,/^[\w-]{43}$/)
  await assert.rejects(accepted.select(owner,userToken))
  for(const scope of [foreign,next,another,review])assert.equal(await second.take(scope,choice),null)
  const row=(await pool.query("SELECT * FROM facebook_authorizations")).rows[0]
  assert.equal(row.ciphertext.includes(Buffer.from(userToken)),false)
  assert.equal(await second.peek(owner,choice),userToken)
  assert.equal(await new FacebookStore(pool,randomBytes(32).toString("base64")).peek(owner,choice),null)
  await assert.rejects(second.bind(owner,connection))
  const redeemed=await Promise.all([store.take(owner,choice),second.take(owner,choice)])
  assert.deepEqual(redeemed.filter(Boolean),[userToken])
  const receipt=redeemed[0]?store:second
  await receipt.bind(owner,connection)
  await assert.rejects(receipt.bind(owner,connection))
  assert.equal((await pool.query("SELECT ciphertext FROM facebook_authorizations")).rows[0].ciphertext,null)
  const bound=(await pool.query("SELECT ciphertext FROM facebook_spaces")).rows[0]
  assert.equal(bound.ciphertext.includes(Buffer.from(connection.token)),false)
  assert.deepEqual(await second.connection(next),connection)
  await pool.query("UPDATE facebook_spaces SET page=jsonb_set(page,'{id}','\"991\"'::jsonb)")
  assert.equal(await store.connection(owner),null)
})

test("one publication claim, no resends, page-bound measurements retained without a credential",database,async t=>{
  const {pool,key,store,connect}=await setup(t)
  const second=new FacebookStore(pool,key)
  await connect()
  const draft=await store.draft(owner,page.id,"გავტესტოთ",asset)
  assert.equal(draft.status,"draft")
  assert.equal(draft.photo,true)
  assert.deepEqual(await second.photo(next,draft.id),asset)
  assert.deepEqual(await store.list(owner),[draft])
  assert.equal(await store.claim(owner,draft.id,"100"),false)
  await assert.rejects(store.measured(owner,draft.id,result))
  await assert.rejects(store.finish(owner,draft.id,"published","151_175"))
  const claims=await Promise.all(Array.from({length:8},(_,i)=>(i%2?store:second).claim(owner,draft.id,page.id)))
  assert.equal(claims.filter(Boolean).length,1)
  await assert.rejects(store.finish(owner,draft.id,"published","900_175"))
  await store.finish(owner,draft.id,"published","151_175")
  await assert.rejects(store.finish(owner,draft.id,"rejected",null))
  assert.equal(await store.claim(owner,draft.id,page.id),false)
  await store.measured(owner,draft.id,result)
  await assert.rejects(store.measured(owner,draft.id,{...result,permalink:"https://example.test/"}))
  assert.equal(await second.disconnect(next,"100"),false)
  assert.equal(await second.disconnect(next,page.id),true)
  assert.equal(await store.connection(owner),null)
  const post=await store.post(owner,draft.id)
  assert.deepEqual(post?.result,result)
  assert.equal(post?.status,"published")
  assert.ok(post?.measuredAt)
  await assert.rejects(second.measured(next,draft.id,result))
  assert.equal((await pool.query("SELECT ciphertext FROM facebook_spaces")).rows[0].ciphertext,null)
  assert.equal((await pool.query("SELECT 1 FROM social_provider_account_bindings")).rowCount,0)
})

test("foreign owners, old sessions, archived or transferred brands cannot read or publish",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  await connect(foreign)
  await connect(another)
  const draft=await store.draft(owner,page.id,"Draft",asset)
  const hidden=async(s:FBScope)=>{
    assert.deepEqual(await store.list(s),[])
    assert.equal(await store.photo(s,draft.id),null)
    assert.equal(await store.post(s,draft.id),null)
    assert.equal(await store.claim(s,draft.id,page.id),false)
  }
  await hidden(foreign)
  await hidden(another)
  await hidden({...owner,sessionId:foreign.sessionId})
  await assert.rejects(store.start({...owner,brandId:foreign.brandId}))
  await pool.query("UPDATE brand_profiles SET archived=true")
  await hidden(owner)
  await pool.query("UPDATE brand_profiles SET archived=false; UPDATE brands SET workspace_id='b' WHERE id='brand-a'")
  await hidden(owner)
  await hidden({...foreign,brandId:"brand-a"})
  await pool.query("UPDATE brands SET workspace_id='a' WHERE id='brand-a'; UPDATE auth_session SET \"expiresAt\"=now() WHERE id='session-a'")
  await hidden(owner)
  assert.equal(await store.connection(owner),null)
  assert.deepEqual(await store.connection(next),connection)
  await pool.query("UPDATE auth_user SET \"emailVerified\"=false WHERE id='owner'")
  await hidden(next)
})

test("reviewer grant and media expire together, and logout purges only that isolated scope",database,async t=>{
  const {pool,store,connect}=await setup(t)
  const other={...review,sessionId:"a".repeat(64)}
  await connect(owner)
  await connect(review)
  const draft=await store.draft(review,page.id,"Review",asset)
  await assert.rejects(store.start({...review,brandId:owner.brandId}))
  assert.equal(await store.photo(owner,draft.id),null)
  assert.equal(await store.connection(other),null)
  await connect(other)
  await store.clearReview(review.sessionId)
  assert.equal(await store.connection(review),null)
  assert.equal(await store.photo(review,draft.id),null)
  assert.deepEqual(await store.connection(other),connection)
  await pool.query("UPDATE facebook_spaces SET expires_at=now() WHERE owner_id IS NULL")
  assert.equal(await store.connection(other),null)
  await store.purge()
  assert.equal((await pool.query("SELECT 1 FROM facebook_spaces")).rowCount,1)
  assert.equal((await pool.query("SELECT 1 FROM facebook_posts")).rowCount,0)
  assert.deepEqual(await store.connection(owner),connection)
})

test("superseded, expired and revoked choices cannot rebind an account",database,async t=>{
  const {pool,store,choose,connect}=await setup(t)
  await connect()
  const choice=await choose()
  const latest=await choose()
  assert.equal(await store.peek(owner,choice),null)
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE phase='selecting'")
  assert.equal(await store.take(owner,latest),null)
  await store.purge()
  assert.equal((await pool.query("SELECT 1 FROM facebook_authorizations WHERE ciphertext IS NOT NULL")).rowCount,0)
  const attempt=await store.start(owner)
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE phase='pending'")
  assert.equal(await store.consume(owner,attempt),false)
  assert.equal(await store.take(owner,await choose()),userToken)
  assert.equal(await store.disconnect(next,page.id),true)
  await assert.rejects(store.bind(owner,connection))
  assert.equal(await store.connection(owner),null)
})

test("unknown and rejected sends are final, and a changed page cannot take another page's draft",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  const draft=await store.draft(owner,page.id,"Draft",null)
  await connect(owner,{...connection,page:{...page,id:"400"}})
  assert.equal(await store.claim(owner,draft.id,page.id),false)
  assert.equal(await store.claim(owner,draft.id,"400"),false)
  for(const state of ["unknown","rejected"] as const){
    const post=await store.draft(owner,"400",state,null)
    assert.equal(await store.claim(owner,post.id,"400"),true)
    if(state==="unknown"){
      await pool.query("UPDATE facebook_posts SET claimed_at=now()-interval '4 minutes' WHERE id=$1",[post.id])
      assert.equal((await store.post(owner,post.id))?.status,"unknown")
    }
    await store.finish(owner,post.id,state,null)
    assert.equal((await store.post(owner,post.id))?.status,state)
    assert.equal(await store.claim(owner,post.id,"400"),false)
  }
  for(let i=0;i<22;i++)await store.draft(owner,"400","Draft "+i,null)
  assert.equal((await store.list(owner)).length,20)
  assert.equal((await store.list(owner))[0]?.message,"Draft 21")
  await assert.rejects(store.draft(owner,"400","A".repeat(5001),null))
  await assert.rejects(store.draft(owner,"400","Large",{bytes:new Uint8Array(4000001),mime:"image/jpeg"}))
})

test("the same content cannot race across two previews or be resent after an unknown result",database,async t=>{
  const {pool,store,connect,key}=await setup(t)
  await connect()
  const peer=new FacebookStore(pool,key)
  const first=await store.draft(owner,page.id,"Duplicate",asset)
  const twin=await peer.draft(next,page.id,"Duplicate",asset)
  const claims=await Promise.all([store.claim(owner,first.id,page.id),peer.claim(next,twin.id,page.id)])
  assert.equal(claims.filter(Boolean).length,1)
  const [sent,blocked]=claims[0]?[first,twin] as const:[twin,first] as const
  await store.finish(owner,sent.id,"published","151_190")
  assert.equal(await store.claim(owner,blocked.id,page.id),false)
  const different=await peer.draft(next,page.id,"Duplicate",null)
  assert.equal(await peer.claim(next,different.id,page.id),true)
  await peer.finish(next,different.id,"rejected",null)
  await pool.query("UPDATE facebook_posts SET published_at=now()-interval '11 minutes' WHERE id=$1",[sent.id])
  assert.equal(await store.claim(owner,blocked.id,page.id),true)
  await store.finish(owner,blocked.id,"unknown",null)
  await pool.query("UPDATE facebook_posts SET claimed_at=now()-interval '15 minutes' WHERE id=$1",[blocked.id])
  const third=await peer.draft(next,page.id,"Duplicate",asset)
  assert.equal(await peer.claim(next,third.id,page.id),false)
  const noPhoto=await peer.draft(next,page.id,"Duplicate",null)
  assert.equal(await peer.claim(next,noPhoto.id,page.id),true)
})

test("the 25-draft rolling limit is shared by sessions but isolated by brand",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  await connect(another)
  const attempts=await Promise.allSettled(Array.from({length:28},(_,i)=>store.draft(i%2?owner:next,page.id,"test "+i,null)))
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,25)
  await assert.rejects(store.draft(owner,page.id,"blocked",null),/rate limited/)
  assert.ok(await store.draft(another,page.id,"allowed",null))
  await pool.query("UPDATE facebook_posts SET created_at=now()-interval '61 minutes'")
  assert.ok(await store.draft(next,page.id,"after",null))
})
