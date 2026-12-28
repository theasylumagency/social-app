import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import sharp from "sharp"
import { shift } from "../src/application/analytics/brand-overview"
import { VIDEO_10S_CREDITS } from "../src/application/subscriptions/catalog.mjs"
import type { ReelDirection } from "../src/blueprints/social/reels"
import { reelAction, reelTransaction, reelView, ReelError } from "../src/infrastructure/postgres/reel-store"
import { addVisualCredits, readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import {
  approveCabinetVideos, approveWeeklyVideos, dispatchWeeklyVideo, productionForWeek, videoOverview,
} from "../src/infrastructure/postgres/weekly-video-store"
import type { Outline, Placement } from "../src/lib/brand/week"
import { runReelTick } from "../src/worker/reels"
import { emptyPosts, type PostOutline } from "../src/blueprints/social/weekly-planning/posts"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

const dbOnly = { skip: !process.env.DATABASE_URL }
const owner = "pilot"
const access = { userId:owner, workspaceId:"shared" }
const denied = (error: unknown) => error instanceof ReelError && [400,403,409].includes(error.status)
const direction: ReelDirection = {
  anchor:"თითის შეხება სახელურთან", signature:"ხელს კამერით ახლოდან მივყვებით.",
  shots:[{seconds:10,action:"ხელი სახელურს ფრთხილად ეხება.",visual:"კამერა თითს ჭიქის სახელურამდე მიჰყვება.",sound:"მაგიდის ჭრიალი"}],
  voice:"", delivery:"", speech:"", review:"შეამოწმე თითის მოძრაობა.",
}

async function fixture(t: TestContext) {
  for (const [key, value] of Object.entries({
    UNDA_ACCESS_MODE:"closed-beta", META_TRIAL_OWNER_ID:owner, UNDA_REEL_OWNER_ID:owner,
    BILLING_MODE:"flitt-sandbox", SOCIAL_PUBLISHING_ENABLED:"false",
  })) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("No external calls in weekly video tests") })
  t.after(() => assert.equal(fetch.mock.callCount(),0))
  const brand = randomUUID()
  const schema = "weekly_video_" + randomUUID().replaceAll("-", "")
  const admin = new Pool({ connectionString:process.env.DATABASE_URL })
  await admin.query("CREATE SCHEMA " + schema)
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set("options","-c search_path=" + schema)
  const pool = new Pool({ connectionString:url.href })
  t.after(async () => {
    await pool.end()
    try { await admin.query("DROP SCHEMA " + schema + " CASCADE") } finally { await admin.end() }
  })
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(file,dir),"utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('pilot','Pilot','pilot@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('shared','pilot');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      VALUES ('order','shared','studio','year',699000,'approved',now()-interval '2 days',now()+interval '363 days','studio','year',now())`)
  await pool.query("INSERT INTO brands(id,workspace_id,created_at) VALUES ($1,'shared',now())", [brand])
  await pool.query("INSERT INTO brand_profiles(brand_id,name) VALUES ($1,'A')", [brand])
  const week: string = (await pool.query(`SELECT to_char(date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')
    + interval '7 days','YYYY-MM-DD') AS week`)).rows[0].week
  const item: Placement = {title:"სახელური",channel:"facebook",date:week,format:"reel",why:"გაცნობა",videoSource:"illustrative"}
  const revision = (items:Placement[]=[item], accepted=true) => reelTransaction(pool,async db => {
    const plan:Outline = {strategy:null,goal:"გაცნობა",priority:"awareness",signal:"views",brief:"ჭიქა",stage:0,
      focus:"ხელოსნის სამუშაო დღე",basis:"სცენა",watch:"ნახვები",items,deferred:[]}
    await db.query("SELECT id FROM brands WHERE id=$1 FOR UPDATE",[brand])
    const id = (await db.query(`INSERT INTO cabinet_week_versions(brand_id,owner_id,week_start,source,reason,body,accepted)
      VALUES ($1,$2,$3,'edited','test',$4,$5) RETURNING id::text`,[brand,owner,week,plan,accepted])).rows[0].id
    if (accepted) await approveCabinetVideos(db,owner,brand,week,id,plan)
  })
  const wallet = () => readVisualWallet(pool,access)
  const emptyWallet = async () => {
    const {period,includedCredits} = await wallet()
    await pool.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund,allowance_start)
      VALUES($1,'shared',$2,'manual_adjustment','prior-test-usage','allowance',$3)`,
    [randomUUID(),-includedCredits,period!.start])
  }
  const photo = async (background="blue",source=brand) => {
    const id = randomUUID()
    const content = await sharp({create:{width:90,height:160,channels:3,background}}).webp().toBuffer()
    await pool.query(`INSERT INTO visual_generations
      (id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,aspect_ratio,request_kind,status,completed_at)
      SELECT $1,workspace_id,id,gen_random_uuid(),'photo','fixture','test','low','9:16','generate','succeeded',now()
      FROM brands WHERE id=$2`,[id,source])
    await pool.query("INSERT INTO visual_assets(generation_id,content,width,height) VALUES($1,$2,90,160)",[id,content])
    return {id,content}
  }
  const pending = async (title=item.title) => {
    const task = (await reelView(pool,owner,brand)).weekly.find(q=>q.title===title)
    assert.ok(task)
    return task.id
  }
  const bind = (id:string,photoIds:string[],extra:Record<string,unknown>={}) => reelAction(pool,owner,{
    action:"references",brand,id,photoIds,approve:true,credits:VIDEO_10S_CREDITS,...extra,
  })
  const choose = async () => bind(await pending(),[(await photo()).id])
  const calls = {director:0,renderer:0}
  const rendered:Buffer[][] = []
  const tick = () => runReelTick(pool,owner,{
    reason:async <T,>() => {
      calls.director++
      return structuredClone(direction) as T
    },
    render:async input => {
      calls.renderer++
      rendered.push(input.photos?.map(p=>p.data)??[])
      return {video:Buffer.alloc(384,42), audio:false, seconds:10, width:720, height:1280, costUsd:0.2,
        usage:{total_input_tokens:100,total_output_tokens:57920,total_thought_tokens:0,total_tokens:58020}}
    },
    observe:async () => { throw Error("Unrequested inspection") },
  })
  const overview = async () => (await videoOverview(pool,owner,brand,week))!
  const dispatch = () => dispatchWeeklyVideo(pool,owner)
  const debits = async () => (await wallet()).history.filter(h=>h.reason==="video_success").map(h=>h.delta)
  return {pool, brand, week, item, revision, wallet, emptyWallet, calls, tick, dispatch, overview, debits,
    photo,pending,bind,choose,rendered}
}

test("each confirmed selection unlocks one weekly film and dispatch skips earlier unassigned briefs",dbOnly,async t=>{
  const {item,revision,wallet,calls,tick,dispatch,overview,debits,photo,pending,bind,rendered} = await fixture(t)
  const plan:Placement[] = [item,{...item,title:"ჭიქის სახელოსნო",format:"video"},
    {...item,title:"ფოტო",format:"image"},{...item,title:"ინტერვიუ",format:"video",videoSource:"original"}]
  const before = (await wallet()).availableCredits
  await revision(plan,false)
  assert.equal(await dispatch(),false)
  await revision(plan)
  assert.deepEqual((await overview()).tasks.map(q=>q.state),["pending","pending"])
  assert.deepEqual((await overview()).tasks.map(q=>q.referenceCount),[0,0])
  assert.equal(await dispatch(),false)
  assert.equal((await wallet()).reservedCredits,0)
  assert.equal(await tick(),false)
  assert.deepEqual(calls,{director:0,renderer:0})
  const [a,b,c] = await Promise.all([photo("red"),photo("green"),photo("blue")])
  const selections = [[c,a,b],[b,a]]
  for (let i=0;i<2;i++) {
    const post = 2-i
    const selected = selections[i]!
    const id = await pending(plan[post-1]!.title)
    await bind(id,selected.map(p=>p.id))
    assert.equal((await overview()).tasks.find(q=>q.postKey==="p"+post)?.referenceCount,selected.length)
    assert.equal((await wallet()).reservedCredits,0)
    const race = await Promise.all([dispatch(),dispatch()])
    assert.equal(race.filter(Boolean).length,1)
    assert.equal((await wallet()).reservedCredits,VIDEO_10S_CREDITS)
    assert.equal(await tick(),true)
    assert.equal((await overview()).tasks.find(q=>q.postKey==="p"+post)?.stage,"render")
    assert.equal(await dispatch(),false)
    assert.equal((await debits()).length,i)
    assert.equal(await tick(),true)
    assert.equal((await overview()).tasks.find(q=>q.postKey==="p"+post)?.stage,"ready")
    assert.deepEqual(rendered[i],selected.map(p=>p.content))
    assert.equal((await wallet()).reservedCredits,0)
    assert.equal((await wallet()).availableCredits,before-(i+1)*VIDEO_10S_CREDITS)
  }
  await revision(plan)
  assert.equal(await dispatch(),false)
  assert.equal(await tick(),false)
  assert.deepEqual(calls,{director:2,renderer:2})
  assert.deepEqual(await debits(),[-VIDEO_10S_CREDITS,-VIDEO_10S_CREDITS])
})

test("weekly references require a current, same-brand, explicit, one-time approval",dbOnly,async t=>{
  const {pool,brand,revision,pending,bind,photo,dispatch,tick,wallet,calls,overview} = await fixture(t)
  await revision()
  const id = await pending()
  const sibling = randomUUID()
  await pool.query("INSERT INTO brands(id,workspace_id,created_at) VALUES ($1,'shared',now())",[sibling])
  const first = (await photo()).id, second = (await photo("red")).id
  const foreign = (await photo("green",sibling)).id
  for (const ids of [[],[first,first],[first,foreign],[first,randomUUID()],[first,second,randomUUID(),randomUUID()]])
    await assert.rejects(bind(id,ids),denied)
  await assert.rejects(bind(id,[first],{approve:false}),denied)
  await assert.rejects(bind(id,[first],{credits:VIDEO_10S_CREDITS+1}),denied)
  assert.equal(await dispatch(),false)
  assert.equal(await tick(),false)
  const race = await Promise.allSettled([bind(id,[first]),bind(id,[second])])
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1)
  await assert.rejects(bind(id,[first]),denied)
  assert.deepEqual((await reelView(pool,owner,brand)).weekly,[])
  await revision()
  assert.notEqual(await pending(),id)
  await assert.rejects(bind(id,[first]),denied)
  assert.equal((await overview()).tasks[0]?.referenceCount,0)
  assert.equal(await dispatch(),false)
  assert.equal(await tick(),false)
  assert.equal((await wallet()).reservedCredits,0)
  assert.deepEqual(calls,{director:0,renderer:0})
})

test("if one asset disappears before dispatch the whole selection must be confirmed again",dbOnly,async t=>{
  const {pool,revision,pending,bind,photo,dispatch,tick,wallet,calls,overview,debits} = await fixture(t)
  await revision()
  const id = await pending()
  const a = await photo(), b = await photo("green")
  await bind(id,[a.id,b.id])
  await pool.query("DELETE FROM visual_assets WHERE generation_id=$1",[b.id])
  assert.equal(await dispatch(),false)
  assert.equal((await overview()).tasks[0]?.referenceCount,0)
  assert.equal(await pending(),id)
  assert.equal((await wallet()).reservedCredits,0)
  assert.equal(await tick(),false)
  assert.deepEqual(await debits(),[])
  assert.deepEqual(calls,{director:0,renderer:0})
})

test("shortfall defers the brief without borrowing and a real top-up resumes it on recheck",dbOnly,async t=>{
  const {pool,brand,week,item,revision,wallet,emptyWallet,calls,tick,dispatch,overview,debits,choose} = await fixture(t)
  await emptyWallet()
  await revision()
  assert.equal((await overview()).tasks[0]?.state,"waiting")
  await choose()
  assert.equal(await dispatch(),false)
  assert.equal(await tick(),false)
  assert.equal((await wallet()).reservedCredits,0)
  assert.equal((await pool.query("SELECT check_after>now() AS later FROM weekly_video_production")).rows[0].later,true)
  const nextWeek = () => productionForWeek(pool,owner,brand,shift(week,7))
  const brief = (await nextWeek())?.deferred?.[0]
  assert.equal(brief?.title,item.title)
  assert.equal(brief?.goal,item.why)
  assert.ok(brief?.fallback)
  assert.equal(brief?.renewalAt,(await wallet()).period!.end.toISOString())
  assert.deepEqual(calls,{director:0,renderer:0})
  await addVisualCredits(pool,access,{reason:"credit_purchase",delta:VIDEO_10S_CREDITS,grantKey:"purchased"})
  await pool.query("UPDATE weekly_video_production SET check_after=now()-interval '1 second'")
  // The video alone fits, but its replacement would be unprotected.
  const reserve=(await nextWeek())!.illustrationReserve!
  assert.ok(reserve>0)
  assert.equal(await dispatch(),false)
  assert.equal((await wallet()).reservedCredits,0)
  await addVisualCredits(pool,access,{reason:"credit_purchase",delta:reserve,grantKey:"illustrations"})
  await pool.query("UPDATE weekly_video_production SET check_after=now()-interval '1 second'")
  assert.equal(await dispatch(),true)
  assert.equal(await tick(),true)
  assert.deepEqual(await debits(),[])
  assert.equal(await tick(),true)
  assert.deepEqual(await debits(),[-VIDEO_10S_CREDITS])
  assert.equal((await wallet()).availableCredits,reserve)
  assert.equal((await nextWeek())?.deferred,undefined)
})

test("a missed placement expires even without photos and rejects late approvals",dbOnly,async t=>{
  const {pool,week,revision,calls,tick,dispatch,debits,pending,bind,photo} = await fixture(t)
  await revision()
  const id = await pending()
  const past = shift(week,-14)
  await pool.query("UPDATE cabinet_week_versions SET week_start=$1",[past])
  await pool.query("UPDATE weekly_video_production SET week_start=$1,due_date=$1",[past])
  await assert.rejects(bind(id,[(await photo()).id]),denied)
  assert.equal(await dispatch(),false)
  assert.equal((await pool.query("SELECT state FROM weekly_video_production")).rows[0].state,"expired")
  assert.equal(await tick(),false)
  assert.deepEqual(calls,{director:0,renderer:0})
  assert.deepEqual(await debits(),[])
})

test("a draft superseding approval between direction and render releases the hold without a provider call",dbOnly,async t=>{
  const {revision,wallet,calls,tick,dispatch,overview,debits,choose} = await fixture(t)
  const before = (await wallet()).availableCredits
  await revision()
  await choose()
  assert.equal(await dispatch(),true)
  assert.equal(await tick(),true)
  assert.equal((await overview()).tasks[0]?.stage,"render")
  assert.equal((await wallet()).reservedCredits,VIDEO_10S_CREDITS)
  await revision([],false)
  assert.equal(await tick(),true)
  assert.equal((await overview()).tasks[0]?.stage,"failed")
  assert.deepEqual(calls,{director:1,renderer:0})
  assert.equal((await wallet()).reservedCredits,0)
  assert.equal((await wallet()).availableCredits,before)
  assert.deepEqual(await debits(),[])
})

test("a still-current approved placement resumes when the next month's allowance actually arrives",dbOnly,async t=>{
  const {pool,revision,wallet,emptyWallet,calls,dispatch,tick,overview,debits,choose} = await fixture(t)
  const quota = (await wallet()).includedCredits
  await emptyWallet()
  await revision()
  await choose()
  assert.equal((await overview()).tasks[0]?.confirmed,true)
  assert.equal(await dispatch(),false)
  assert.equal((await wallet()).availableCredits,0)
  assert.deepEqual(calls,{director:0,renderer:0})
  // Move the paid annual subscription across a monthly boundary in this schema only.
  await pool.query("UPDATE sandbox_checkouts SET cycle_start=now()-interval '36 days' WHERE id='order'")
  await pool.query("UPDATE weekly_video_production SET check_after=now()-interval '1 second'")
  assert.equal(await dispatch(),true)
  assert.equal((await wallet()).reservedCredits,VIDEO_10S_CREDITS)
  assert.equal(await tick(),true)
  assert.equal(await tick(),true)
  assert.deepEqual(await debits(),[-VIDEO_10S_CREDITS])
  const next = await wallet()
  assert.equal(next.availableCredits,quota-VIDEO_10S_CREDITS)
  assert.equal(next.purchasedCredits,0)
  assert.equal((await pool.query("SELECT 1 FROM sandbox_credit_orders")).rowCount,0)
})

async function approvedBatch(f: Awaited<ReturnType<typeof fixture>>, price = VIDEO_10S_CREDITS) {
  const {pool,brand,week} = f
  const production = await productionForWeek(pool,owner,brand,week)
  assert.ok(production?.aiVideo)
  assert.equal(production.videoCredits,VIDEO_10S_CREDITS)
  const initial = await planningFixture()
  Object.assign(initial,{brandId:brand,week,ownerId:owner})
  initial.payload.production = {...production,videoCredits:price}
  const run = await completePlanningFixture(initial)
  run.status = "approved"
  const scheduled = scheduleFixture()
  const post:PostOutline = {
    ...scheduled.posts[0]!, title:"სახელურის ამბავი", dayOffset:1, format:"reel",
    videoFallback:"სახელურის ძველი ფოტო გამოვიყენოთ.",
    visual:{kind:"video",source:"illustrative",aspectRatio:"9:16",description:"წარმოსახვითი სცენა",
      frames:["ხელი სახელურს ფრთხილად ეხება."]},
  }
  const original:PostOutline = {...post,title:"ინტერვიუ",visual:{...post.visual,source:"client_original"}}
  const posts = {...emptyPosts(),outline:{...scheduled,posts:[post,original]},
    copies:{p1:copyFixture(),p2:copyFixture()},review:{summary:"მზადაა",issues:[]}}
  await reelTransaction(pool,async db=>{
    await db.query("SELECT id FROM brands WHERE id=$1 FOR UPDATE",[brand])
    await db.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
      VALUES ($1,$2,$3,$4,1,'approved','ready',$5)`,[run.id,owner,brand,week,run.payload])
    await db.query(`INSERT INTO weekly_post_batches(run_id,status,step,payload,approved_at,approved_by_user_id)
      VALUES ($1,'ready','ready',$2,now(),$3)`,[run.id,posts,owner])
    await approveWeeklyVideos(db,run,posts)
  })
  return {run,post}
}

test("an approved full weekly batch renders a shared illustrative Reel once and excludes client originals",dbOnly,async t=>{
  const f = await fixture(t)
  const {calls,dispatch,tick,overview,debits} = f
  const {post} = await approvedBatch(f)
  const {tasks} = await overview()
  assert.equal(tasks.length,1)
  assert.equal(tasks[0]?.title,post.title)
  assert.equal(tasks[0]?.fallback,post.videoFallback)
  assert.equal(await dispatch(),false)
  const photo = await f.photo()
  await f.bind(await f.pending(post.title),[photo.id])
  assert.equal(await dispatch(),true)
  assert.equal(await tick(),true)
  assert.deepEqual(await debits(),[])
  assert.equal(await tick(),true)
  assert.equal((await overview()).tasks[0]?.stage,"ready")
  assert.deepEqual(f.rendered,[[photo.content]])
  assert.equal(await dispatch(),false)
  assert.deepEqual(calls,{director:1,renderer:1})
  assert.deepEqual(await debits(),[-VIDEO_10S_CREDITS])
})

test("a stale credit quote in an approved weekly batch cannot start paid production",dbOnly,async t=>{
  const f = await fixture(t)
  await approvedBatch(f,VIDEO_10S_CREDITS+1)
  assert.deepEqual((await f.overview()).tasks,[])
  assert.equal(await f.dispatch(),false)
  assert.equal(await f.tick(),false)
  assert.deepEqual(await f.debits(),[])
})

test("a newer planning version makes the earlier weekly batch ineligible for dispatch",dbOnly,async t=>{
  const f = await fixture(t)
  const {pool,brand,week,overview,dispatch,wallet,tick,calls} = f
  const {run,post} = await approvedBatch(f)
  const id = await f.pending(post.title)
  assert.equal((await overview()).tasks[0]?.state,"pending")
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES ($1,$2,$3,$4,2,'ready','ready',$5)`,[randomUUID(),owner,brand,week,run.payload])
  await assert.rejects(f.bind(id,[(await f.photo()).id]),denied)
  assert.equal(await dispatch(),false)
  assert.deepEqual((await overview()).tasks,[])
  assert.equal((await wallet()).reservedCredits,0)
  assert.equal(await tick(),false)
  assert.deepEqual(calls,{director:0,renderer:0})
})
