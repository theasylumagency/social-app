import assert from "node:assert/strict"
import {randomBytes,randomUUID} from "node:crypto"
import {readdir,readFile} from "node:fs/promises"
import test,{type TestContext} from "node:test"
import {Pool} from "pg"
import sharp from "sharp"
import {metaOrigin, type Pilot} from "../src/infrastructure/meta/pilot"
import {ChannelStore,publicChannelFile} from "../src/infrastructure/postgres/channel-store"
import {FacebookStore} from "../src/infrastructure/postgres/facebook-store"

const database={skip:!process.env.DATABASE_URL}
const owner={ownerId:"owner",brandId:"brand",sessionId:"session",review:false}
const page={id:"1549294398259662",name:"Test",businessName:"Example",businessId:"4568349533377368"}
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

import {instagramTick} from "../src/worker/instagram-autopilot"
import {autopilotPanel,changeAutopilot} from "../src/infrastructure/postgres/autopilot-store"
import type {Candidate} from "../src/infrastructure/postgres/autopilot-source"
import type {InstagramAccount,InstagramInput} from "../src/infrastructure/meta/instagram"

async function fixture(t:TestContext){
  const {pool,key}=await setup(t)
  const account:InstagramAccount={pageId:page.id,id:"17841449780554151",username:"unda_pro",accountType:"UNKNOWN"}
  const pilot:Pilot={key,ownerId:"owner",brandId:"brand",pageId:page.id,
    graph:{businessId:page.businessId,appSecret:"mock-only",appId:"1717116366864383",configId:"789",version:"v27.0",redirectUri:metaOrigin+"/api/meta/callback"},
    instagram:{id:account.id,username:account.username,businessVerified:false}}
  const db=new ChannelStore(pool,key,owner)
  assert.ok(await db.consume(await db.start(page.id),page.id))
  await db.bind("test-token",account)
  const runId=randomUUID()
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
    VALUES('paid','studio','studio','month',100,'approved',now()-interval '1 day',now()+interval '1 day','studio','month')`)
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES ($1,'owner','brand',date_trunc('week',now()),1,'ready','ready','{}')`,[runId])
  await pool.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES ($1,'ready','ready','{}')",[runId])
  const plan:Candidate[]=[], mail:string[]=[],messages:string[]=[],sent:InstagramInput[]=[],publications:string[]=[]
  const add=async(key:string,kind:"image"|"carousel"="image",reason:string|null=null)=>{
    const assetIds:string[]=[]
    for(let slot=0;slot<(kind==="image"?1:2);slot++){
      const id=randomUUID()
      const bytes=await sharp({create:{width:100,height:100,channels:3,background:slot?"blue":"green"}}).jpeg().toBuffer()
      await pool.query(`INSERT INTO weekly_post_assets(id,run_id,post_key,slot,name,width,height,content)
        VALUES($1,$2,$3,$4,'photo.jpg',100,100,$5)`,[id,runId,key,slot,bytes])
      assetIds.push(id)
    }
    const c:Candidate={runId,key,kind,reason,title:key,caption:"ტესტი "+key,assetIds,due:new Date(Date.now()+90_000),version:key}
    plan.push(c)
    return c
  }
  const panel=()=>autopilotPanel(pool,pilot)
  const change=async(action:string,fields:Record<string,string>={})=>changeAutopilot(pool,pilot,owner,
    new URLSearchParams({action,revision:(await panel()).revision,confirm:"yes",...fields}),
    async(_db,_owner,_brand,_since,_now,run,key)=>plan.find(c=>c.runId===run&&c.key===key)??null)
  const due=async(c:Candidate)=>{
    c.due=new Date(Date.now()-1_000)
    await pool.query("UPDATE ig_autopilot_items SET due_at=$1 WHERE source_key=$2",[c.due,c.key])
  }
  let fail=false,mailFail=false
  const instagram={
    identity:async()=>account,
    grant:async()=>{throw Error()},
    results:async()=>{throw Error()},
    status:async()=>"FINISHED" as const,
    create:async(token:string,a:InstagramAccount,media:InstagramInput)=>{
      assert.equal(token,"test-token");assert.equal(a.id,account.id);sent.push(media);return String(100+sent.length)
    },
    publish:async(token:string,a:InstagramAccount,id:string)=>{
      publications.push(id)
      if(fail)throw new Error("Network response lost")
      return "9000"
    },
  }
  const tick=()=>instagramTick({pool,pilot,instagram,candidates:async()=>plan,sendEmail:async m=>{mail.push(m.to);messages.push(m.text);if(mailFail)throw new Error("Not delivered")}})
  await tick()
  return {pool,db,panel,change,add,due,tick,sent,publications,mail,messages,failMail:()=>{mailFail=true},loseResponse:()=>{fail=true},instagram}
}

test("only the flagged post waits for its owner while a sibling publishes, and a single approval releases only that post",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto",email:"yes"}))
  const first=await f.add("p1","carousel","გადაამოწმე ფასი.")
  first.needsApproval=true
  const second=await f.add("p2")
  const third=await f.add("p3","image","დაადასტურე შეთავაზება.")
  third.needsApproval=true
  await f.tick()
  const panel=await f.panel()
  const held=panel.items.find(i=>i.title==="p1")!,other=panel.items.find(i=>i.title==="p3")!
  assert.ok(held.jobId&&held.canApprove&&held.approvalRevision)
  assert.equal((await f.db.get(held.jobId))?.caption,first.caption)
  const media=(await f.db.files(held.jobId))[0]!.link_key
  assert.equal(await publicChannelFile(f.pool,media),null)
  assert.ok(f.messages.some(m=>m.includes("&id="+held.jobId)&&m.includes("დასტურს")))
  assert.equal(f.sent.length,1)
  assert.equal(await f.change("auto_ack",{item:held.id}),false)
  const fields={item:held.id,job:held.jobId,revision:held.approvalRevision}
  assert.equal(await f.change("auto_approve",{...fields,job:other.jobId!}),false)
  assert.equal(await f.change("auto_approve",{...fields,confirm:"no"}),false)
  await f.due(second)
  await f.tick()
  assert.deepEqual(f.publications,["101"])
  assert.equal((await f.panel()).mode,"auto")
  assert.equal(f.mail.length,2)
  assert.equal((await f.panel()).items.find(i=>i.id===held.id)?.approvalRevision,held.approvalRevision)
  assert.deepEqual((await Promise.all([f.change("auto_approve",fields),f.change("auto_approve",fields)])).sort(),[false,true])
  assert.equal((await f.panel()).items.find(i=>i.id===other.id)?.state,"held")
  assert.equal(f.publications.length,1)
  assert.equal(f.sent.length,1)
  await f.tick()
  await f.tick()
  assert.deepEqual(f.sent.map(m=>m.kind),["image","child","child","carousel"])
  await f.due(first)
  await f.tick()
  await f.tick()
  assert.deepEqual(f.publications,["101","104"])
  assert.equal(f.mail.length,2)
  assert.ok(await f.change("auto_cancel",{item:other.id}))
  assert.equal((await f.panel()).items.find(i=>i.id===other.id)?.state,"cancelled")
  assert.equal((await f.panel()).mode,"auto")
})

test("week approval cannot approve an exception and stale, expired or changed decisions never authorize a send",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"weekly"}))
  const first=await f.add("p1","image","გადაამოწმე ფასი.")
  first.needsApproval=true
  await f.add("p2")
  const third=await f.add("p3","image","დაადასტურე შეთავაზება.")
  third.needsApproval=true
  await f.tick()
  const panel=await f.panel(),one=panel.items.find(i=>i.title==="p1")!,three=panel.items.find(i=>i.title==="p3")!
  assert.ok(await f.change("auto_week",{week:panel.items.find(i=>i.title==="p2")!.week}))
  assert.equal((await f.panel()).items.filter(i=>i.state==="queued").length,1)
  const fields={item:one.id,job:one.jobId!,revision:one.approvalRevision!}
  first.version="edited"
  assert.equal(await f.change("auto_approve",fields),false)
  first.version="p1"
  assert.ok(await f.change("auto_approve",fields))
  first.version="after-approval"
  first.caption="ეს ტექსტი დამკვეთს არ დაუმტკიცებია."
  await f.due(third)
  await f.tick()
  assert.equal(await f.change("auto_approve",{item:three.id,job:three.jobId!,revision:three.approvalRevision!}),false)
  const latest=await f.panel()
  assert.equal(latest.items.find(i=>i.id===one.id)?.state,"held")
  assert.match(latest.items.find(i=>i.id===three.id)?.reason??"",/დასტური/)
  assert.equal(latest.items.filter(i=>i.canApprove).length,0)
  assert.equal(f.sent.length,1)
  assert.equal(f.publications.length,0)
})

test("owner can hold just one queued draft, then release it with single-use, version-specific consent",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  const c=await f.add("p1")
  c.due=new Date(Date.now()+600_000)
  await f.add("p2")
  await f.tick()
  const first=(await f.panel()).items.find(i=>i.title==="p1")!
  assert.ok(first.canHold)
  assert.ok(await f.change("auto_hold",{item:first.id}))
  await f.tick()
  const state=await f.panel()
  assert.equal(state.mode,"auto")
  assert.equal(state.items.find(i=>i.title==="p2")?.state,"queued")
  const held=state.items.find(i=>i.id===first.id)!
  assert.ok(held.canApprove)
  const decision={item:held.id,job:held.jobId!,revision:held.approvalRevision!}
  assert.ok(await f.change("auto_approve",decision))
  assert.ok(await f.change("auto_hold",{item:first.id}))
  assert.equal(await f.change("auto_approve",decision),false)
  assert.equal((await f.panel()).items.find(i=>i.id===first.id)?.state,"held")
  assert.equal(f.sent.length,1)
})

test("a later team question withdraws the pending Instagram container and waits for the new decision",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto",email:"yes"}))
  const c=await f.add("p1")
  await f.tick()
  const first=(await f.panel()).items[0]!
  const key=(await f.db.files(first.jobId!))[0]!.link_key
  assert.ok(await publicChannelFile(f.pool,key))
  c.needsApproval=true
  c.reason="გადაამოწმე აქციის ვადა."
  c.version="new-decision"
  await f.tick()
  const pending=(await f.panel()).items[0]!
  assert.equal(await publicChannelFile(f.pool,key),null)
  assert.equal((await f.db.get(first.jobId!))?.state,"failed")
  assert.ok(pending.canApprove)
  assert.notEqual(pending.jobId,first.jobId)
  assert.equal(f.mail.length,1)
  assert.equal(f.publications.length,0)
  const fields={item:pending.id,job:pending.jobId!,revision:pending.approvalRevision!}
  assert.ok(await f.change("auto_approve",fields))
  await f.tick()
  await f.due(c)
  await f.tick()
  assert.deepEqual(f.publications,["102"])
})

test("disconnect and stop revoke outstanding decisions, even if the same handle returns",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  const record=await f.add("p1","image","დასტური საჭიროა")
  record.needsApproval=true
  await f.tick()
  const item=(await f.panel()).items[0]!
  assert.ok(item.canApprove)
  await f.db.disconnect()
  assert.equal((await f.panel()).mode,"manual")
  assert.ok(await f.db.consume(await f.db.start(page.id),page.id))
  await f.db.bind("another-token",{pageId:page.id,id:"17841449780554151",username:"unda_pro",accountType:"UNKNOWN"})
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  assert.equal(await f.change("auto_approve",{item:item.id,job:item.jobId!,revision:item.approvalRevision!}),false)
  const other=await f.add("p2","image","გადაამოწმე ფასი")
  other.needsApproval=true
  await f.tick()
  assert.ok(await f.change("auto_stop"))
  assert.equal((await f.panel()).items.find(i=>i.title==="p2")?.state,"cancelled")
  assert.equal(f.sent.length,0)
})

test("opt-in, verified owner notices, frozen previews, no early or repeated sends even with two ticks",database,async t=>{
  const f=await fixture(t)
  assert.equal((await f.panel()).mode,"manual")
  assert.equal((await f.panel()).online,true)
  assert.equal(await f.change("auto_set",{mode:"auto",confirm:"no"}),false)
  assert.ok(await f.change("auto_set",{mode:"auto",email:"yes"}))
  const c=await f.add("p1")
  await f.add("p2","image","გადასამოწმებელია ფასი")
  await Promise.all([f.tick(),f.tick()])
  assert.deepEqual(f.mail,["editor@example.test"])
  const items=(await f.panel()).items
  const j=items.find(i=>i.state==="queued")!.jobId!
  const h=items.find(i=>i.state==="held")!
  assert.ok(h.reason)
  assert.equal(await f.db.move(j,"draft","preparing"),false)
  assert.equal(f.publications.length,0)
  const link=(await f.db.files(j))[0]!.link_key
  assert.ok(await publicChannelFile(f.pool,link))
  assert.ok(await f.change("auto_ack",{item:h.id}))
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  assert.equal((await f.panel()).items.length,1)
  await f.due(c)
  await Promise.all([f.tick(),f.tick()])
  await f.tick()
  assert.deepEqual(f.publications,["101"])
  assert.equal((await f.panel()).items[0]?.state,"published")
  assert.equal(await publicChannelFile(f.pool,link),null)
  assert.equal(f.sent.length,1)
  assert.equal(f.mail.length,1)
})

test("weekly batch freezes the visible posts, carousel order and lost response remain one shot",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"weekly",email:"yes"}))
  const c=await f.add("p1","carousel")
  await f.tick()
  assert.equal(f.sent.length,0)
  const first=await f.panel(),week=first.items[0]!.week
  await f.add("p2")
  await f.tick()
  assert.equal(await f.change("auto_week",{week,revision:first.revision}),false)
  assert.ok(await f.change("auto_cancel",{item:(await f.panel()).items.find(i=>i.title==="p2")!.id}))
  assert.ok(await f.change("auto_week",{week}))
  await f.tick()
  await f.tick()
  assert.deepEqual(f.sent.map(x=>x.kind),["child","child","carousel"])
  f.loseResponse()
  await f.due(c)
  await f.tick()
  await f.tick()
  assert.deepEqual(f.publications,["103"])
  assert.deepEqual(f.mail,["editor@example.test"])
  assert.equal((await f.panel()).items.find(i=>i.title==="p1")?.state,"unknown")
})

test("cancel, pause, changed source and reconnect revoke access without silent retries",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  const c=await f.add("p1")
  await f.tick()
  const first=(await f.panel()).items[0]!
  const key=(await f.db.files(first.jobId!))[0]!.link_key
  assert.ok(await f.change("auto_stop"))
  assert.equal(await publicChannelFile(f.pool,key),null)
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  await f.due(c)
  const other=await f.add("p2")
  await f.tick()
  other.version="changed"
  await f.due(other)
  await f.tick()
  await f.add("p3")
  await f.tick()
  await f.db.disconnect()
  await f.tick()
  assert.equal((await f.panel()).mode,"manual")
  assert.deepEqual((await f.panel()).items.map(i=>i.state).sort(),["cancelled","held","held"])
  assert.equal(f.mail.length,0)
  assert.equal(f.publications.length,0)
})

test("owner can stop even during final status check and expired access fails closed",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  const c=await f.add("p1")
  await f.tick()
  await f.due(c)
  f.instagram.status=async()=>{assert.ok(await f.change("auto_stop"));return "FINISHED"}
  await f.tick()
  assert.equal((await f.panel()).items[0]?.state,"cancelled")
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  await f.add("p2")
  await f.tick()
  await f.pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now()")
  await f.tick()
  assert.equal((await f.panel()).mode,"manual")
  assert.equal(f.publications.length,0)
})

test("an attachment can arrive later, a held post never resumes without explicit recheck",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto"}))
  const c=await f.add("p1","image","აკლია ფოტო")
  c.awaitingMedia=true
  c.due=new Date(Date.now()+3*60*60_000)
  await f.tick()
  assert.equal((await f.panel()).items.length,0)
  c.due=new Date(Date.now()+60*60_000)
  await f.tick()
  const item=(await f.panel()).items[0]!
  assert.equal(item.state,"held")
  assert.equal(item.canRecheck,true)
  c.awaitingMedia=false
  c.reason=null
  c.version="new"
  await f.tick()
  assert.equal((await f.panel()).items[0]?.state,"held")
  assert.equal(await f.change("auto_recheck",{item:item.id,confirm:"no"}),false)
  assert.ok(await f.change("auto_recheck",{item:item.id}))
  await f.tick()
  const queued=(await f.panel()).items[0]!
  assert.equal(queued.state,"queued")
  assert.ok(queued.jobId)
  assert.equal(await f.change("auto_recheck",{item:item.id}),false)
  assert.equal(f.sent.length,0)
})

test("a late job is held and the owner receives one notice",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto",email:"yes"}))
  const c=await f.add("p1")
  await f.tick()
  c.due=new Date(Date.now()-16*60_000)
  await f.pool.query("UPDATE ig_autopilot_items SET due_at=$1",[c.due])
  await f.tick()
  assert.equal(f.publications.length,0)
  assert.equal((await f.panel()).items[0]?.state,"held")
  assert.equal(f.mail.length,1)
})

test("failed optional email keeps the dashboard alert without sending twice",database,async t=>{
  const f=await fixture(t)
  assert.ok(await f.change("auto_set",{mode:"auto",email:"yes"}))
  f.failMail()
  await f.add("p1","image","რედაქტორმა მოითხოვა გადამოწმება.")
  await f.tick()
  await f.tick()
  const item=(await f.panel()).items[0]!
  assert.equal(item.state,"held")
  assert.match(item.reason!,/რედაქტორმა.*ელფოსტაზე ვერ გაიგზავნა/)
  assert.equal(f.mail.length,1)
  assert.equal(f.sent.length,0)
})
