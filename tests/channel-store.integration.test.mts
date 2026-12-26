import assert from "node:assert/strict"
import {randomBytes,randomUUID} from "node:crypto"
import {readdir,readFile} from "node:fs/promises"
import test,{type TestContext} from "node:test"
import {Pool} from "pg"
import type {FBScope} from "../src/infrastructure/meta/facebook-types"
import type {InstagramAccount} from "../src/infrastructure/meta/instagram"
import {ChannelStore,publicChannelFile} from "../src/infrastructure/postgres/channel-store"
import {FacebookStore} from "../src/infrastructure/postgres/facebook-store"

const database={skip:!process.env.DATABASE_URL}
const owner={ownerId:"owner",brandId:"brand",sessionId:"session",review:false}
const another={...owner,sessionId:"other"}
const sibling={...owner,brandId:"sibling"}
const foreign={ownerId:"foreign",brandId:"outside",sessionId:"foreign-session",review:false}
const page={id:"123",name:"Test",businessName:"Example",businessId:"10"}
const account:InstagramAccount={pageId:page.id,id:"456",username:"sample",accountType:"BUSINESS"}
const token="mock-ig-test-only"
const jpeg=Buffer.from([255,216,255,224,30,255,217])
const sample={channel:"instagram" as const,kind:"image" as const,destination_id:account.id,label:"@sample",
  caption:"ერთი დღე",source_reel:null,images:[jpeg]}

async function setup(t:TestContext){
  const schema="channels_"+randomUUID().replaceAll("-","")
  const connectionString=process.env.DATABASE_URL!
  const admin=new Pool({connectionString})
  const url=new URL(connectionString)
  url.searchParams.set("options","-c search_path="+schema)
  const pool=new Pool({connectionString:url.href})
  t.after(async()=>{
    await pool.end()
    try{await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE")}finally{await admin.end()}
  })
  await admin.query("CREATE SCHEMA "+schema)
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  const dir=new URL("../db/migrations/",import.meta.url)
  for(const name of (await readdir(dir)).filter(n=>n.endsWith(".sql")).sort()){
    await pool.query(await readFile(new URL(name,dir),"utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
    ('owner','Editor','editor@example.test',true),('foreign','Other','other@example.test',true);
    INSERT INTO auth_session(id,"userId",token,"updatedAt","expiresAt") VALUES
    ('session','owner','a',now(),now()+interval '1 day'),('other','owner','b',now(),now()+interval '1 day'),
    ('foreign-session','foreign','c',now(),now()+interval '1 day');
    INSERT INTO workspaces(id,owner_user_id) VALUES ('studio','owner'),('outside','foreign');
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('brand','studio',now()),('sibling','studio',now()),('outside','outside',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('brand','Test')`)
  const key=randomBytes(32).toString("base64")
  const fb=new FacebookStore(pool,key)
  const state=await fb.start(owner)
  assert.ok(await fb.consume(owner,state))
  const choice=await fb.select(owner,"mock-user-test-only")
  await fb.take(owner,choice)
  await fb.bind(owner,{page,token:"mock-page-test-only"})
  const make=(s:FBScope=owner)=>new ChannelStore(pool,key,s)
  const store=make()
  const connect=async(a:InstagramAccount=account)=>{
    const state=await store.start(page.id)
    assert.ok(await store.consume(state,page.id))
    await store.bind(token,a)
  }
  return {pool,fb,make,store,connect}
}

test("Instagram grants are one-use, session and Page bound, encrypted independently of Facebook",database,async t=>{
  const {pool,fb,make,store,connect}=await setup(t)
  const state=await store.start(page.id)
  assert.match(state,/^ig_[\w-]{40}$/)
  assert.equal(await store.consume(state,"321"),false)
  for(const scope of [another,foreign,sibling,{...owner,review:true},{...owner,sessionId:foreign.sessionId}]){
    assert.equal(await make(scope).consume(state,page.id),false)
  }
  const replica=make()
  const attempts=await Promise.all([store.consume(state,page.id),replica.consume(state,page.id)])
  assert.equal(attempts.filter(Boolean).length,1)
  await assert.rejects(make().bind(token,account))
  const callback=attempts[0]?store:replica
  await callback.bind(token,account)
  await assert.rejects(callback.bind(token,account))
  assert.equal(await store.consume(state,page.id),false)
  assert.deepEqual(await make(another).connection(),{token,account})
  assert.equal(await make(sibling).connection(),null)
  const row=(await pool.query("SELECT ciphertext FROM ig_trial_connections")).rows[0]
  assert.equal(row.ciphertext.includes(Buffer.from(token)),false)
  assert.equal(await new ChannelStore(pool,randomBytes(32).toString("base64"),owner).connection(),null)
  await pool.query(`UPDATE ig_trial_connections SET account=jsonb_set(account,'{username}','"swapped"')`)
  assert.equal(await store.connection(),null)
  const expired=await store.start(page.id)
  await pool.query("UPDATE ig_trial_attempts SET created_at=now()-interval '11 minutes'")
  assert.equal(await store.consume(expired,page.id),false)
  assert.ok(await store.consume(await store.start(page.id),page.id))
  await replica.disconnect()
  await assert.rejects(store.bind(token,account))
  assert.equal((await fb.connection(owner))?.page.id,page.id)
  await connect({...account,accountType:"UNKNOWN"})
  await assert.rejects(store.draft({...sample,kind:"story",caption:""}))
  await fb.disconnect(owner,page.id)
  assert.equal(await store.connection(),null)
  await assert.rejects(store.start(page.id))
})

test("private Instagram media, duplicate claims, timed fetch access, publication and historical measurements",database,async t=>{
  const {pool,make,store,connect}=await setup(t)
  await connect()
  const id=await store.draft(sample)
  const copy=await store.draft({...sample,label:"renamed"})
  const files=await store.files(id)
  const key=files[0]!.link_key
  assert.match(key,/^[\w-]{43}$/)
  assert.equal(JSON.stringify(await store.list()).includes(key),false)
  assert.deepEqual(await store.file(id,0),{bytes:jpeg,mime:"image/jpeg"})
  assert.equal(await publicChannelFile(pool,key),null)
  assert.equal(await publicChannelFile(pool,key+"x"),null)
  for(const scope of [foreign,sibling,{...owner,review:true},{...owner,brandId:foreign.brandId},{...owner,sessionId:foreign.sessionId}]){
    const other=make(scope)
    assert.deepEqual(await other.list(),[])
    assert.equal(await other.get(id),null)
    assert.deepEqual(await other.files(id),[])
    assert.equal(await other.file(id,0),null)
    assert.equal(await other.move(id,"draft","preparing"),false)
    await assert.rejects(other.measure(id,{views:2}))
  }
  assert.equal(await store.move(id,"draft","published",{media_id:"11"}),false)
  const race=await Promise.all([store,make(another)].map(s=>s.move(id,"draft","preparing")))
  assert.equal(race.filter(Boolean).length,1)
  assert.equal(await store.move(copy,"draft","preparing"),false)
  assert.deepEqual(await publicChannelFile(pool,key),{bytes:jpeg,mime:"image/jpeg"})
  const approved=(await store.get(id))?.approved_at
  assert.ok(approved instanceof Date)
  assert.ok(await store.move(id,"preparing","waiting",{container_id:"58"}))
  assert.deepEqual((await store.get(id))?.approved_at,approved)
  assert.deepEqual((await publicChannelFile(pool,key))?.bytes,jpeg)
  await pool.query("UPDATE brand_profiles SET archived=true")
  assert.equal(await publicChannelFile(pool,key),null)
  assert.equal(await store.connection(),null)
  await pool.query("UPDATE brand_profiles SET archived=false")
  await pool.query(`UPDATE auth_session SET "expiresAt"=now()-interval '1 minute' WHERE id='session'`)
  assert.equal(await store.get(id),null)
  assert.equal(await store.move(id,"waiting","publishing"),false)
  const resumed=make(another)
  await assert.rejects(resumed.measure(id,{views:1}))
  assert.ok(await resumed.move(id,"waiting","publishing"))
  assert.equal(await publicChannelFile(pool,key),null)
  assert.ok(await resumed.move(id,"publishing","published",{media_id:"60"}))
  assert.equal(await resumed.move(id,"publishing","published",{media_id:"61"}),false)
  await assert.rejects(resumed.measure(id,{permalink:"https://example.test/"}))
  await resumed.measure(id,{views:1,likes:null})
  await resumed.measure(id,{views:2,permalink:"https://www.instagram.com/p/abc/"})
  assert.equal((await resumed.get(id))?.results?.views,2)
  assert.equal((await resumed.get(id))?.permalink,"https://www.instagram.com/p/abc/")
  assert.equal((await pool.query("SELECT * FROM direct_channel_measures")).rowCount,2)
})

test("carousel parent creation is claimed once and a 30-minute link is never extended by polling",database,async t=>{
  const {pool,make,store,connect}=await setup(t)
  await connect()
  await assert.rejects(store.draft({...sample,kind:"carousel"}))
  await assert.rejects(store.draft({...sample,images:[Buffer.from("not an image")]}))
  const id=await store.draft({...sample,kind:"carousel",images:[jpeg,Buffer.concat([jpeg,Buffer.of(0)])]})
  const key=(await store.files(id))[1]!.link_key
  assert.ok(await store.move(id,"draft","preparing"))
  await store.child(id,0,"10")
  await assert.rejects(store.child(id,0,"11"))
  assert.equal(await store.move(id,"preparing","waiting"),false)
  await store.child(id,1,"12")
  assert.ok(await store.move(id,"preparing","waiting"))
  assert.equal(await store.move(id,"waiting","publishing"),false)
  const race=await Promise.all([store,make()].map(s=>s.move(id,"waiting","preparing")))
  assert.equal(race.filter(Boolean).length,1)
  assert.ok(await store.move(id,"preparing","waiting",{container_id:"15"}))
  assert.equal(await store.move(id,"waiting","preparing"),false)
  assert.ok(await publicChannelFile(pool,key))
  await pool.query("UPDATE direct_channel_jobs SET approved_at=now()-interval '31 minutes'")
  assert.equal(await publicChannelFile(pool,key),null)
  assert.ok(await store.move(id,"waiting","unknown"))
  assert.equal(await store.move(id,"unknown","publishing"),false)
})

test("only same-brand ready films are usable, Facebook never serves a public URL, and disconnect revokes IG access",database,async t=>{
  const {pool,store,connect}=await setup(t)
  const film=Buffer.alloc(128,75)
  const reel=randomUUID(),other=randomUUID()
  for(const id of [reel,other]){
    await pool.query(`INSERT INTO reel_jobs(id,owner_id,brand_id,request_id,concept,goal,profile,state,direction,omni_prompt,rendered_request_at)
      VALUES($1,'owner',$2,gen_random_uuid(),'test','attention','{}','ready','{}','private',now())`,[id,id===reel?"brand":"sibling"])
    await pool.query("INSERT INTO reel_movies(job_id,content) VALUES($1,$2)",[id,film])
  }
  const draft={...sample,kind:"reel" as const,channel:"facebook" as const,source_reel:reel,images:[],destination_id:page.id}
  await assert.rejects(store.draft({...draft,source_reel:other}))
  const id=await store.draft(draft)
  const key=(await store.files(id))[0]!.link_key
  assert.deepEqual(await store.file(id,0),{bytes:film,mime:"video/mp4"})
  assert.ok(await store.move(id,"draft","preparing"))
  assert.equal(await publicChannelFile(pool,key),null)
  assert.ok(await store.move(id,"preparing","publishing",{media_id:"1000"}))
  assert.ok(await store.move(id,"publishing","processing"))
  assert.ok(await store.move(id,"processing","published",{permalink:"https://www.facebook.com/reel/1000/"}))
  await connect()
  const story=await store.draft({...sample,kind:"video_story",source_reel:reel,images:[],caption:""})
  const link=(await store.files(story))[0]!.link_key
  assert.ok(await store.move(story,"draft","preparing"))
  assert.deepEqual(await publicChannelFile(pool,link),{bytes:film,mime:"video/mp4"})
  await store.disconnect()
  assert.equal(await publicChannelFile(pool,link),null)
  assert.equal(await store.move(story,"preparing","waiting",{container_id:"70"}),false)
})
