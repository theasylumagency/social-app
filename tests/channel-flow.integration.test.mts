import assert from "node:assert/strict"
import {randomBytes,randomUUID} from "node:crypto"
import {readdir,readFile} from "node:fs/promises"
import test,{type TestContext} from "node:test"
import {Pool} from "pg"
import {JSDOM} from "jsdom"
import sharp from "sharp"
import {channelFlow} from "../src/infrastructure/web/channel-flow"
import {metaOrigin, type Pilot} from "../src/infrastructure/meta/pilot"
import {requestPilot} from "../src/infrastructure/meta/channel-config"
import {ChannelStore,publicChannelFile} from "../src/infrastructure/postgres/channel-store"
import {FacebookStore} from "../src/infrastructure/postgres/facebook-store"

const database={skip:!process.env.DATABASE_URL}
const owner={ownerId:"owner",brandId:"brand",sessionId:"session",review:false}
const page={id:"123",name:"Test",businessName:"Example",businessId:"10"}
async function setup(t:TestContext,connectedPage=page){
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
  await fb.bind(owner,{page:connectedPage,token:"mock-page-test-only"})
  return {pool,fb,key}
}

test("Instagram OAuth, frozen private preview, one-shot publishing and independent readback on a shared portfolio",database,async t=>{
  const {pool,fb,key}=await setup(t)
  const scope=owner
  const db=new ChannelStore(pool,key,scope)
  const pilot:Pilot={key,ownerId:owner.ownerId,brandId:owner.brandId,pageId:page.id,
    graph:{businessId:page.businessId,appSecret:"private-test-app-secret",appId:"12345",configId:"789",version:"v27.0",redirectUri:metaOrigin+"/api/meta/callback"},
    instagram:{id:"455",username:"sample",businessVerified:false}}
  const pilots:Pilot[]=[{...pilot,brandId:"sibling",pageId:"225",instagram:{id:"878",username:"other",businessVerified:false}},pilot]
  const uri=metaOrigin+"/api/meta/trial?panel=channels&brand="+scope.brandId
  const get=(path=uri)=>new Request(path)
  const post=(action:string,csrf:string,fields:Record<string,string>={},origin=metaOrigin)=>new Request(uri,{
    method:"POST",headers:{origin},body:new URLSearchParams({action,csrf,...fields})})
  const image=randomUUID()
  const webp=await sharp({create:{width:80,height:110,channels:3,background:"#eee"}}).webp().toBuffer()
  const calls:string[]=[]
  const transport:typeof fetch=async(input,init)=>{
    const req=new Request(input,init)
    const p=new URL(req.url).pathname.replace(/^\/v27\.0\//,"")
    calls.push(req.method+" "+p)
    const account={id:"455",username:"sample"}
    switch(p){
      case "oauth/access_token":return Response.json({access_token:"private-user-token",expires_in:90001})
      case "me/permissions":return Response.json({data:["business_management","instagram_manage_insights","instagram_basic","pages_show_list","pages_read_engagement","instagram_content_publish"].map(permission=>({permission,status:"granted"}))})
      case "123":return Response.json({id:"123",access_token:"private-page-token",instagram_business_account:account})
      case "me":return Response.json({id:"123",instagram_business_account:account})
      case "455/media":return Response.json({id:"727"})
      case "727":return Response.json({id:"727",status_code:"FINISHED"})
      case "455/media_publish":return Response.json({id:"940"})
      case "940":return Response.json({id:"940",owner:{id:"455"},username:"sample",media_product_type:"FEED",permalink:"https://www.instagram.com/p/abc/"})
      case "940/insights":return Response.json({data:[{name:"reach",period:"lifetime",values:[{value:17}]}]})
      default:throw Error("unexpected call")
    }
  }
  const deps={db,scope,store:fb,pilot,configId:"902",sharing:true,transport,
    visuals:async()=>[{id:image,label:"test",ratio:"4:5"}],reels:async()=>[],
    asset:async(id:string)=>id===image?{bytes:webp,mime:"image/webp"}:null}
  const run=(req:Request)=>channelFlow(req,deps)
  function formkey(text:string){
    const key=/name="csrf" value="([\w-]{43})"/.exec(text)?.[1]
    assert.ok(key)
    return key
  }
  function url(res:Response){
    assert.equal(res.status,303)
    return new URL(res.headers.get("location")!)
  }
  const initial=await (await run(get())).text()
  const csrf=formkey(initial)
  assert.equal((await run(get(uri+"&brand=sibling"))).status,404)
  assert.equal((await run(post("connect",csrf,{},"https://invalid.test"))).status,403)
  assert.equal((await channelFlow(get(),{...deps,scope:{...scope,review:true}})).status,404)
  assert.equal((await channelFlow(get(),{...deps,pilot:pilots[0]!})).status,404)
  const login=url(await run(post("connect",csrf)))
  assert.equal(login.origin,"https://www.facebook.com")
  assert.equal(login.searchParams.get("config_id"),"902")
  const callback=new URL(pilot.graph.redirectUri+"?code=mock-auth-code&state="+login.searchParams.get("state"))
  assert.equal(await requestPilot(callback,pilots,pool,"other"),null)
  assert.equal(await requestPilot(new URL(callback.href+"&brand=sibling"),pilots,pool,"session"),null)
  assert.equal(await requestPilot(callback,pilots,pool,"session"),pilot)
  assert.equal(url(await run(get(callback.href))).searchParams.get("notice"),"connected")
  assert.equal(await requestPilot(callback,pilots,pool,"session"),null)
  assert.equal(url(await run(get(callback.href))).searchParams.get("notice"),"cancelled")
  assert.equal((await fb.connection(scope))?.token,"mock-page-test-only")
  const connected=await (await run(get())).text()
  assert.doesNotMatch(connected,/instagram-story|private-page-token|private-user-token/)
  const next=formkey(connected)
  const beforeCheck=calls.length
  assert.equal(url(await run(post("verify",next))).searchParams.get("notice"),"verified")
  assert.deepEqual(calls.slice(beforeCheck),["GET me"])
  const fbState=await fb.start(scope)
  const fbUrl=new URL(pilot.graph.redirectUri+"?state="+fbState)
  assert.equal(await requestPilot(fbUrl,pilots,pool,"session"),pilot)
  assert.equal(await requestPilot(fbUrl,pilots,pool,"other"),null)
  const saved=url(await run(post("draft",next,{format:"instagram-image",image,caption:"ტესტი <script>"})))
  const id=saved.searchParams.get("id")!
  assert.ok(id)
  const draft=await (await run(get(saved.href))).text()
  assert.match(draft,/&lt;script&gt;/)
  const fileKey=(await db.files(id))[0]!.link_key
  assert.ok(!draft.includes(fileKey))
  assert.equal(await publicChannelFile(pool,fileKey),null)
  assert.equal((await run(get(saved.href+"&slot=0"))).headers.get("content-type"),"image/jpeg")
  assert.equal((await run(post("approve",next,{id}))).status,403)
  const ok=formkey(draft)
  assert.equal(url(await channelFlow(post("approve",ok,{id}),{...deps,sharing:false})).searchParams.get("notice"),"disabled")
  assert.equal(url(await run(post("approve",ok,{id}))).searchParams.get("notice"),"pending")
  assert.ok(await publicChannelFile(pool,fileKey))
  assert.equal((await run(post("publish",ok,{id}))).status,403)
  assert.equal(url(await run(post("refresh",next,{id}))).searchParams.get("notice"),"ready")
  assert.equal(calls.filter(c=>c.endsWith("/media_publish")).length,0)
  const waiting=await (await run(get(saved.href))).text()
  const publish=waiting.split('name="action" value="publish"')[0]!.split("<form ").at(-1)!
  const approval=formkey(publish)
  const twice=await Promise.all([1,2].map(()=>run(post("publish",approval,{id}))))
  assert.ok(twice.some(x=>x.headers.get("location")?.endsWith("notice=published&id="+id)))
  assert.equal(calls.filter(c=>c.endsWith("/media_publish")).length,1)
  assert.equal(await publicChannelFile(pool,fileKey),null)
  assert.equal(url(await run(post("refresh",next,{id}))).searchParams.get("notice"),"measured")
  assert.equal((await db.get(id))?.results?.reach,17)
  assert.equal((await run(post("disconnect",next))).status,303)
  assert.equal(await db.connection(),null)
  assert.ok(await fb.connection(scope))
  const state=await db.start(page.id)
  assert.ok(await db.consume(state,page.id))
  await db.bind("test-page-token",{id:"455",username:"sample",pageId:page.id,accountType:"UNKNOWN"})
  await db.start(page.id)
  assert.ok(await fb.disconnect(scope,page.id))
  for(const table of ["ig_trial_connections","ig_trial_attempts"])assert.equal((await pool.query("SELECT 1 FROM "+table)).rowCount,0)
})

test("autopilot is a separate versioned consent, managed previews cannot be published by hand and stale stop wins",database,async t=>{
  const pinned={...page,id:"1549294398259662",businessId:"4568349533377368"}
  const {pool,fb,key}=await setup(t,pinned)
  const pilot:Pilot={key,ownerId:owner.ownerId,brandId:owner.brandId,pageId:pinned.id,
    graph:{businessId:pinned.businessId,appSecret:"test-only",appId:"1717116366864383",configId:"789",
      version:"v27.0",redirectUri:metaOrigin+"/api/meta/callback"},
    instagram:{id:"17841449780554151",username:"unda_pro",businessVerified:false}}
  const db=new ChannelStore(pool,key,owner)
  assert.ok(await db.consume(await db.start(pinned.id),pinned.id))
  const destination=pilot.instagram!.id
  await db.bind("fake-ig-token",{id:destination,username:"unda_pro",pageId:pinned.id,accountType:"UNKNOWN"})
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
    VALUES('paid','studio','studio','month',69900,'approved',now()-interval '1 day',now()+interval '1 month','studio','month',now());
    INSERT INTO ig_autopilot(owner_id,brand_id,heartbeat_at) VALUES('owner','brand',clock_timestamp())`)
  const uri=metaOrigin+"/api/meta/trial?panel=channels&brand=brand"
  let calls=0
  const deps={db,scope:owner,store:fb,pilot,configId:"902",sharing:true,autopilot:pool,
    transport:async()=>{calls++;throw new Error("No external calls")},
    reels:async()=>[],visuals:async()=>[],asset:async()=>null}
  const get=async(suffix="",sharing=true)=>{
    const result=await channelFlow(new Request(uri+suffix),{...deps,sharing})
    assert.equal(result.status,200)
    return JSDOM.fragment(await result.text())
  }
  const fields=(doc:DocumentFragment,action:string)=>{
    const form=doc.querySelector<HTMLInputElement>(`input[name=action][value="${action}"]`)?.form
    assert.ok(form,action)
    return Object.fromEntries([...form.querySelectorAll<HTMLInputElement>("input[type=hidden]")].map(i=>[i.name,i.value]))
  }
  const post=(data:Record<string,string>,changes:Partial<typeof deps>={})=>
    channelFlow(new Request(uri,{method:"POST",headers:{origin:metaOrigin},body:new URLSearchParams(data)}),{...deps,...changes})
  const notice=(res:Response)=>{
    assert.equal(res.status,303)
    const location=new URL(res.headers.get("location")!)
    assert.equal(location.hash,"#autopilot")
    return location.searchParams.get("notice")
  }
  const doc=await get()
  const settings=fields(doc,"auto_set")
  const optIn={...settings,mode:"weekly",confirm:"yes",email:"yes"}
  const manual=fields(doc,"disconnect")
  assert.equal((await post({...optIn,csrf:manual.csrf!})).status,403)
  assert.equal((await post({...optIn,revision:"changed"})).status,403)
  assert.equal((await post(optIn,{scope:{...owner,sessionId:"other"}})).status,403)
  assert.equal((await post({...settings,mode:"auto"})).status,400)
  assert.equal(notice(await post(optIn,{sharing:false})),"auto_check")
  assert.equal((await get("",false)).querySelector("input[value=auto_set]"),null)
  assert.equal(notice(await post(optIn)),"auto_set")
  assert.equal(notice(await post({...optIn,mode:"auto"})),"auto_check")
  const active=await get()
  assert.ok(active.querySelector("#autopilot input[name=email]:checked"))
  const stop=fields(active,"auto_stop")
  const id=await db.draft({channel:"instagram",kind:"image",caption:"ტესტი",source_reel:null,
    destination_id:destination,label:"@unda_pro",images:[await sharp({create:{width:80,height:80,channels:3,background:"#eee"}}).jpeg().toBuffer()]})
  const personal=fields(await get("&id="+id),"approve")
  await pool.query(`INSERT INTO ig_autopilot_items(id,owner_id,brand_id,source_run,source_key,version,title,due_at,state,job_id)
    VALUES($1,'owner','brand',$2,'p1','version','პოსტი',now()+interval '1 day','review',$3)`,[randomUUID(),randomUUID(),id])
  const preview=await get("&id="+id)
  assert.equal(preview.querySelector("form"),null)
  assert.ok(preview.querySelector('a[href$="#autopilot"]'))
  assert.equal((await post(personal)).status,403)
  assert.equal((await post({...manual,action:"refresh",id})).status,403)
  const week=fields(await get(),"auto_week")
  assert.equal((await post(week)).status,400)
  assert.equal(notice(await post({...week,confirm:"yes"})),"auto_week")
  assert.equal((await pool.query("SELECT state FROM ig_autopilot_items")).rows[0].state,"queued")
  const queued=await get()
  assert.equal(notice(await post(fields(queued,"auto_hold"))),"auto_hold")
  const held=await get()
  assert.equal(held.querySelector("input[value=auto_approve]"),null)
  const single=fields(await get("&id="+id),"auto_approve")
  assert.equal(single.job,id)
  assert.equal((await post(single)).status,400)
  const consent={...single,confirm:"yes"}
  assert.equal((await post({...consent,job:randomUUID()})).status,403)
  assert.equal((await post({...consent,item:randomUUID()})).status,403)
  assert.equal((await post({...consent,csrf:fields(held,"auto_stop").csrf!})).status,403)
  assert.equal((await post(consent,{scope:{...owner,sessionId:"other"}})).status,403)
  assert.equal(notice(await post(consent,{sharing:false})),"auto_check")
  // This fabricated draft has no live reviewed strategy or planning run.
  assert.equal(notice(await post(consent)),"auto_check")
  assert.equal((await pool.query("SELECT state FROM ig_autopilot_items")).rows[0].state,"held")
  assert.equal(notice(await post(stop,{sharing:false})),"auto_stop")
  assert.equal((await pool.query("SELECT state FROM ig_autopilot_items")).rows[0].state,"cancelled")
  assert.equal((await pool.query("SELECT mode FROM ig_autopilot")).rows[0].mode,"manual")
  assert.equal((await post(personal)).status,403)
  assert.equal(calls,0)
})
