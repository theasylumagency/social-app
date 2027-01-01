import assert from "node:assert/strict"
import {randomBytes,randomUUID} from "node:crypto"
import {readdir,readFile} from "node:fs/promises"
import test,{type TestContext} from "node:test"
import {Pool} from "pg"
import type {FBScope} from "../src/infrastructure/meta/facebook-types"
import type {InstagramAccount} from "../src/infrastructure/meta/instagram"
import {ChannelStore,publicChannelFile} from "../src/infrastructure/postgres/channel-store"
import {runOriginalSchedule} from "../src/infrastructure/web/original-schedule"
import {channelFlow,tbilisiSchedule} from "../src/infrastructure/web/channel-flow"
import {metaOrigin,metaPilot} from "../src/infrastructure/meta/pilot"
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

async function setup(t:TestContext,businessId=page.businessId){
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
  await fb.bind(owner,{page:{...page,businessId},token:"mock-page-test-only"})
  const make=(s:FBScope=owner)=>new ChannelStore(pool,key,s)
  const store=make()
  const connect=async(a:InstagramAccount=account)=>{
    const state=await store.start(page.id)
    assert.ok(await store.consume(state,page.id))
    await store.bind(token,a)
  }
  return {pool,fb,make,store,connect,key}
}

async function pageChoice(fb:FacebookStore,scope:FBScope){
  assert.ok(await fb.consume(scope,await fb.start(scope)))
  const choice=await fb.select(scope,"mock-user-test-only")
  assert.equal(await fb.take(scope,choice),"mock-user-test-only")
}

test("a released Page can move to exactly one brand without transferring history or Instagram access",database,async t=>{
  const {pool,key,connect,store}=await setup(t)
  const fb=new FacebookStore(pool,key,true)
  await connect()
  const post=await fb.draft(owner,page.id,"private draft",null)
  const job=await store.draft(sample)
  await pageChoice(fb,owner)
  assert.ok(await store.consume(await store.start(page.id),page.id))
  assert.ok(await fb.disconnect(another,page.id))
  assert.equal(await fb.connection(owner),null)
  assert.equal(await store.connection(),null)
  await assert.rejects(fb.bind(owner,{page,token:"stale-page"}))
  await assert.rejects(store.bind(token,account))
  assert.equal((await pool.query("SELECT 1 FROM ig_trial_attempts")).rowCount,0)
  assert.equal((await pool.query("SELECT 1 FROM ig_trial_connections")).rowCount,0)

  // Both browsers passed discovery while the Page was free. Only one bind may commit.
  const contenders=[sibling,foreign].map(scope=>({scope,db:new FacebookStore(pool,key,true)}))
  await Promise.all(contenders.map(({db,scope})=>pageChoice(db,scope)))
  const results=await Promise.allSettled(contenders.map(({db,scope})=>
    db.bind(scope,{page,token:"new-"+scope.brandId})))
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1)
  for(const [i,{scope,db}] of contenders.entries()){
    assert.deepEqual(await db.connection(scope),results[i]!.status==="fulfilled"?{page,token:"new-"+scope.brandId}:null)
    assert.equal(await db.post(scope,post.id),null)
    const ig=new ChannelStore(pool,key,scope,true)
    assert.equal(await ig.connection(),null)
    assert.equal(await ig.get(job),null)
  }
  assert.equal((await fb.post(owner,post.id))?.message,"private draft")
  assert.equal(await fb.connection(owner),null)
})

test("the same Instagram ID cannot race into two brands and is reusable after an explicit disconnect",database,async t=>{
  const {pool,key}=await setup(t)
  const fb=new FacebookStore(pool,key,true)
  await pageChoice(fb,sibling)
  await fb.bind(sibling,{page:{...page,id:"789"},token:"other-page"})
  const contenders=[owner,sibling].map((scope,i)=>({
    db:new ChannelStore(pool,key,scope,true),scope,
    ig:{...account,pageId:i?"789":page.id,username:i?"renamed":account.username}
  }))
  const authorize=async({db,ig}:typeof contenders[number])=>{
    assert.ok(await db.consume(await db.start(ig.pageId),ig.pageId))
  }
  await Promise.all(contenders.map(authorize))
  const results=await Promise.allSettled(contenders.map(({db,ig,scope})=>db.bind("ig-"+scope.brandId,ig)))
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1)
  const first=contenders[results.findIndex(r=>r.status==="fulfilled")]!
  const second=contenders[results.findIndex(r=>r.status==="rejected")]!
  assert.deepEqual(await first.db.connection(),{account:first.ig,token:"ig-"+first.scope.brandId})
  assert.equal(await second.db.connection(),null)
  await first.db.disconnect()
  assert.equal((await fb.connection(first.scope))?.page.id,first.ig.pageId)
  await assert.rejects(second.db.bind(token,second.ig))
  await authorize(second)
  await second.db.bind(token,second.ig)
  assert.deepEqual(await second.db.connection(),{token,account:second.ig})
  assert.equal(await first.db.connection(),null)
})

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

test("calendar input uses Tbilisi time and rejects invalid dates",()=>{
  assert.equal(tbilisiSchedule("2027-01-01T00:30")?.toISOString(),"2026-12-31T20:30:00.000Z")
  for(const at of ["","2026-02-29T10:00","2027-01-01T24:00","2027-01-05T12:00Z"])
    assert.equal(tbilisiSchedule(at),null)
})

test("uploaded clips stay private, lock provenance and require explicit, reversible, single-use scheduling",database,async t=>{
  const {pool,store,make,connect,key,fb}=await setup(t,"4568349533377368")
  for(const [name,value] of Object.entries({
    UNDA_ACCESS_MODE:"closed-beta",UNDA_BETA_MEMBER_IDS:owner.ownerId,META_TRIAL_ENABLED:"true",
    META_TRIAL_OWNER_ID:owner.ownerId,META_TRIAL_BRAND_ID:owner.brandId,META_TRIAL_PAGE_ID:page.id,
    META_TRIAL_KEY:key,META_APP_SECRET:"a".repeat(32),BILLING_MODE:"flitt-sandbox",BETTER_AUTH_URL:metaOrigin,
    SOCIAL_PUBLISHING_ENABLED:"false",META_TRIAL_BRANDS:"[]",META_INSTAGRAM_CONFIG_ID:"990",META_INSTAGRAM_TRANSFER:"true",
    META_TRIAL_INSTAGRAM_ID:account.id,META_TRIAL_INSTAGRAM_USERNAME:account.username,
    META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED:"true",
  })){
    const before=process.env[name]
    process.env[name]=value
    t.after(()=>{if(before===undefined)delete process.env[name];else process.env[name]=before})
  }
  await connect()
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      VALUES ('order','studio','studio','year',699000,'approved',now()-interval '2 days',now()+interval '363 days','studio','year',now())`)
  const local=randomUUID(),other=randomUUID(),movie=Buffer.alloc(300,17)
  for(const id of [local,other])await pool.query(`INSERT INTO brand_videos(id,brand_id,owner_id,content,title,seconds,audio,ai_generated)
    VALUES ($1,$2,'owner',$3,'original',17,true,false)`,[id,id===local?owner.brandId:sibling.brandId,movie])
  const input={...sample,source_video:local,images:[],kind:"reel" as const}
  await assert.rejects(store.draft({...input,source_video:other}))
  await assert.rejects(store.draft({...input,source_reel:local}))
  await assert.rejects(store.draft({...input,images:[jpeg]}))
  const id=await store.draft(input)
  const link=(await store.files(id))[0]!.link_key
  const row=await store.get(id)
  assert.ok(row?.schedule_revision)
  assert.equal(row.ai_generated,false)
  assert.equal(row.source_reel,null)
  assert.deepEqual((await store.file(id,0))?.bytes,movie)
  assert.equal(await make(sibling).file(id,0),null)
  await assert.rejects(pool.query("UPDATE brand_videos SET ai_generated=true WHERE id=$1",[local]))
  const calls:string[]=[]
  const transport:typeof fetch=async(input,init)=>{
    const req=new Request(input,init)
    const path=new URL(req.url).pathname.replace(/^\/v27\.0\//,"")
    calls.push(path)
    if(path==="me")return Response.json({id:page.id,instagram_business_account:{id:account.id,username:account.username}})
    if(path===account.id+"/media"){
      const form=new URLSearchParams(await req.text())
      assert.equal(form.has("is_ai_generated"),false)
      assert.equal(form.get("video_url"),metaOrigin+"/api/meta/media/"+link)
      return Response.json({id:"700"})
    }
    if(path==="700")return Response.json({id:"700",status_code:"FINISHED"})
    if(path===account.id+"/media_publish")return Response.json({id:"723"})
    throw Error("unexpected external request")
  }
  const uri=metaOrigin+"/api/meta/trial?panel=channels&brand="+owner.brandId
  const pilot=metaPilot()!
  const flow=(request:Request)=>channelFlow(request,{db:store,scope:owner,store:fb,pilot,configId:"990",
    sharing:true,transport,asset:async()=>null,visuals:async()=>[],reels:async()=>[]})
  const csrf=async()=>{
    const page=await flow(new Request(uri+"&id="+id))
    const key=/name="csrf" value="([\w-]{43})"/.exec(await page.text())?.[1]
    assert.ok(key)
    return key
  }
  const post=(token:string,action:string,data:Record<string,string>={})=>flow(new Request(uri,{
    method:"POST",headers:{origin:metaOrigin},body:new URLSearchParams({action,id,csrf:token,...data})}))
  const draft=await csrf()
  const at=new Date(Date.now()+5*3600000).toISOString().slice(0,16)
  assert.match((await post(draft,"approve")).headers.get("location")!,/notice=reviewed/)
  assert.equal((await post(draft,"schedule",{at,reviewed:"confirmed"})).status,400)
  const schedule={at,reviewed:"confirmed",permission:"publish"}
  assert.match((await post(draft,"schedule",schedule)).headers.get("location")!,/notice=scheduled/)
  assert.equal((await post(draft,"schedule",schedule)).status,403)
  assert.equal(await publicChannelFile(pool,link),null)
  const scheduled=await store.get(id)
  assert.ok(scheduled?.scheduled_at&&scheduled.schedule_revision)
  assert.equal(await store.move(id,"draft","preparing",{revision:scheduled.schedule_revision}),false)
  const duplicate=await store.draft({...input,label:"other label"})
  const revision=(await store.get(duplicate))!.schedule_revision!
  assert.equal(await store.schedule(duplicate,revision,scheduled.scheduled_at),false)
  assert.equal(await store.move(duplicate,"draft","preparing",{revision}),false)
  const tick=()=>runOriginalSchedule(pool,transport)
  await tick()
  assert.equal(calls.length,0)
  assert.match((await post(await csrf(),"unschedule")).headers.get("location")!,/notice=unscheduled/)
  assert.equal((await post(draft,"schedule",schedule)).status,403)
  assert.equal((await store.get(id))?.scheduled_at,null)
  assert.match((await post(await csrf(),"schedule",schedule)).headers.get("location")!,/notice=scheduled/)
  assert.equal(calls.length,0)
  const due=async()=>pool.query("UPDATE direct_channel_jobs SET scheduled_at=now()-interval '1 second',next_check_at=now() WHERE id=$1",[id])
  await due()
  // Scheduled delivery is authorized independently of the browser session.
  await pool.query("DELETE FROM auth_session WHERE id='session'")
  const otherSession=make(another)
  await Promise.all([tick(),tick()])
  assert.equal((await otherSession.get(id))?.state,"waiting")
  assert.equal(calls.filter(p=>p===account.id+"/media").length,1)
  assert.deepEqual((await publicChannelFile(pool,link))?.bytes,movie)
  await due()
  await Promise.all([tick(),tick()])
  assert.equal((await otherSession.get(id))?.state,"published")
  assert.equal(await publicChannelFile(pool,link),null)
  assert.equal(calls.filter(p=>p===account.id+"/media_publish").length,1)
  assert.equal((await pool.query("SELECT 1 FROM reel_credit_reservations")).rowCount,0)
  assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger WHERE reason='video_success'")).rowCount,0)
  const stale=await otherSession.draft({...input,caption:"past"})
  const staleRevision=(await otherSession.get(stale))!.schedule_revision!
  assert.ok(await otherSession.schedule(stale,staleRevision,scheduled.scheduled_at))
  await pool.query("UPDATE direct_channel_jobs SET scheduled_at=now()-interval '16 minutes',next_check_at=now() WHERE id=$1",[stale])
  const before=calls.length
  await tick()
  assert.equal((await otherSession.get(stale))?.state,"failed")
  assert.equal(calls.length,before)
  const later=await otherSession.draft({...input,caption:"different"})
  const fresh=(await otherSession.get(later))!.schedule_revision!
  assert.ok(await otherSession.schedule(later,fresh,scheduled.scheduled_at))
  await otherSession.disconnect()
  assert.equal((await otherSession.get(later))?.state,"failed")
})
