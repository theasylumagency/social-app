import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import sharp from "sharp"
import { currentWeek } from "../src/application/dashboard/model"
import { summarizeCosts } from "../src/application/admin-console/model"
import { readUsage } from "../src/infrastructure/postgres/admin-console-store"
import type { ReelDirection } from "../src/blueprints/social/reels"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import type { OmniInput } from "../src/infrastructure/omni"
import { readMovie, reelAction, reelView } from "../src/infrastructure/postgres/reel-store"
import { runReelTick } from "../src/worker/reels"

const database = { skip: !process.env.DATABASE_URL }
const denied = (error: unknown) => error instanceof Error && "status" in error &&
  [400, 402, 403, 404, 409].includes(Number(error.status))
const owner = "alice"
const other = "bob"
const brand = randomUUID()
const sibling = randomUUID()
const foreign = randomUUID()
const profile = { action:"profile", brand, signature:"ხელს კამერით ახლოდან მივყვებით.", voice:"დაბალი, მშვიდი ხმა", flowVoice:"Charon" }
const direct = () => ({
  action:"direct", brand, requestId:randomUUID(), approve:true, photoId:null,
  goal:"გვერდის დათვალიერების სურვილი", concept:"ხელოსანი მოტეხილ სახელურს ისე უსვამს თითს, თითქოს ამოწმებს, ხომ არ სტკივა.",
})
const direction: ReelDirection = {
  anchor:"თითის შეხება სახელურთან", signature:profile.signature,
  shots:[{seconds:10,action:"ხელი სახელურს ფრთხილად ეხება.",visual:"კამერა თითს ჭიქის სახელურამდე მიჰყვება.",sound:"მაგიდის ჭრიალი"}],
  voice:profile.voice, delivery:"მერვე წამზე, თბილად", speech:"ახლა როგორ ხარ?", review:"შეამოწმე თითის მოძრაობა.",
}
const movie = Buffer.alloc(384, 42)
const inspectionNote = "მეექვსე წამზე ჩანს ხელის მოძრაობა."
const feedback = {
  action:"feedback", brand, observation:"მარცხენა ხელი არ ჩანს.", feedback:"პაუზა დავტოვოთ.",
  audience:"ვიდეოს 25 ნახვა აქვს. გვერდზე გადასვლა უცნობია.",
}

async function fixture(t: TestContext) {
  const schema = "reel_test_" + randomUUID().replaceAll("-", "")
  const admin = new Pool({connectionString:process.env.DATABASE_URL})
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set("options", "-c search_path=" + schema)
  const pool = new Pool({connectionString:url.href})
  t.after(async () => {
    await pool.end()
    try { await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE") }
    finally { await admin.end() }
  })
  await admin.query("CREATE SCHEMA " + schema)
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  // The worker runs only with test doubles. No live credentials are needed.
  for (const k of ["BILLING_MODE","OPENAI_API_KEY","GEMINI_API_KEY"]) {
    const before = process.env[k]
    t.after(() => { if (before === undefined) delete process.env[k]; else process.env[k] = before })
    delete process.env[k]
  }
  process.env.BILLING_MODE = "flitt-sandbox"
  const migrations = new URL("../db/migrations/",import.meta.url)
  for (const file of (await readdir(migrations)).filter(f => f.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(file,migrations),"utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
      ('alice','Alice','alice@example.test',true),('bob','Bob','bob@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('ws-a','alice'),('ws-b','bob');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      SELECT 'checkout-'||id,id,'studio','month',69900,'approved',now()-interval '2 days',now()+interval '28 days','studio','month',now()
      FROM workspaces`)
  await pool.query("INSERT INTO brands(id,workspace_id,created_at) VALUES($1,'ws-a',now()),($2,'ws-a',now()),($3,'ws-b',now())",[brand,sibling,foreign])
  await pool.query("INSERT INTO brand_profiles(brand_id,name) VALUES ($1,'სახელოსნო'),($2,'სხვა სახელოსნო'),($3,'ბაღი')",[brand,sibling,foreign])

  const calls: BrandModelCall[] = []
  const renders: OmniInput[] = []
  const inspections: Buffer[] = []
  const reason: BrandReasoner = async <T,>(call:BrandModelCall) => {
    calls.push(call)
    assert.deepEqual(call.validate?.(direction),[])
    return structuredClone(direction) as T
  }
  const deps = {
    reason,
    render:async (input:OmniInput) => {
      renders.push(input)
      return {video:movie, audio:true, seconds:10, width:720, height:1280, costUsd:0.69519,
        usage:{total_input_tokens:100, total_output_tokens:57920, total_thought_tokens:0, total_tokens:58020}}
    },
    observe:async (video:Buffer,script:ReelDirection) => {
      inspections.push(video)
      assert.deepEqual(script,direction)
      return {observation:inspectionNote, costUsd:0.00132,
        usage:{total_input_tokens:2400,total_output_tokens:200,total_thought_tokens:40,total_tokens:2640}}
    },
  }
  const tick = () => runReelTick(pool,owner,deps)
  const race = () => Promise.all(Array.from({length:3},tick))
  const view = () => reelView(pool,owner,brand)
  const act = (command:unknown) => reelAction(pool,owner,command)
  const photo = async (id: string,background="blue") => {
    const generation = randomUUID()
    const content = await sharp({create:{width:90,height:160,channels:3,background}}).webp().toBuffer()
    await pool.query(`INSERT INTO visual_generations
      (id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,aspect_ratio,request_kind,status,completed_at)
      SELECT $1,workspace_id,id,gen_random_uuid(),'photo','fixture','test','low','9:16','generate','succeeded',now() FROM brands WHERE id=$2`,
      [generation,id])
    await pool.query("INSERT INTO visual_assets(generation_id,content,width,height) VALUES($1,$2,90,160)",[generation,content])
    return {generation, content}
  }
  return { pool, tick, race, view, act, calls, renders, inspections, photo, deps }
}

test("one consent per paid phase under races, pinned voice, private movie and separated creative memory",database,async t => {
  const {pool,act,tick,race,view,calls,renders,inspections,photo} = await fixture(t)
  const asset = await photo(brand)
  const request = {...direct(),photoId:asset.generation}
  await act(profile)
  assert.equal((await view()).flowVoice,profile.flowVoice)
  await assert.rejects(act({...request,approve:false}),denied)
  await Promise.all(Array.from({length:4},()=>act(request)))
  const queued = await view()
  assert.equal(queued.items.length,1)
  const {id,state} = queued.items[0]!
  assert.equal(state,"queued")
  await assert.rejects(act(direct()),denied)
  await assert.rejects(act({...request,concept:"სხვა ჩანაფიქრი"}),denied)
  const render = {action:"render",brand,id,approve:true,credits:20}
  const inspect = {action:"inspect",brand,id,approve:true}
  await assert.rejects(act(render),denied)
  await race()
  assert.equal(calls.length,1)
  const script = (await view()).items[0]!
  assert.equal(script.state,"script")
  assert.deepEqual(script.direction,direction)
  assert.match(script.flowPrompt!,/@Voice: Charon/)
  assert.equal(await tick(),false)
  assert.equal(renders.length,0)
  await assert.rejects(act(inspect),denied)
  await assert.rejects(act({...render,approve:false}),denied)
  await assert.rejects(act({...render,credits:undefined}),denied)
  await assert.rejects(act({...render,credits:19}),denied)
  await assert.rejects(act({...render,credits:30}),denied)
  assert.equal((await view()).budget?.availableCredits,600)
  await assert.rejects(act({...render,brand:sibling}),denied)
  await assert.rejects(reelAction(pool,other,render),denied)
  await act({...profile,voice:"შემდეგი ვიდეოს ხმა",flowVoice:"Leda"})
  await act(render)
  assert.equal((await view()).budget?.availableCredits,580)
  assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger WHERE reason='video_success'")).rowCount,0)
  await assert.rejects(act(render),denied)
  await race()
  assert.equal(renders.length,1)
  assert.equal(renders[0]?.voice,undefined)
  assert.ok(renders[0]?.prompt.includes(direction.voice))
  assert.ok(renders[0]?.prompt.includes(direction.shots[0]!.action!))
  assert.doesNotMatch(renders[0]!.prompt,/@Voice|Charon|Leda|შემდეგი ვიდეოს ხმა/u)
  assert.deepEqual(renders[0]?.photos?.[0]?.data,asset.content)
  assert.equal((await view()).items[0]?.state,"ready")
  assert.deepEqual(await readMovie(pool,owner,brand,id),movie)
  for (const [user,b] of [[owner,sibling],[other,foreign],[other,brand]] as const) {
    const result = await readMovie(pool,user,b,id).catch(e => {assert.ok(denied(e));return null})
    assert.equal(result,null)
  }
  assert.equal(await tick(),false)
  assert.equal(inspections.length,0)
  await assert.rejects(act({...inspect,approve:false}),denied)
  await act(inspect)
  await assert.rejects(act(inspect),denied)
  await race()
  assert.deepEqual(inspections,[movie])
  const after = (await view()).items[0]!
  assert.equal(after.state,"ready")
  assert.equal(after.inspection,"done")
  assert.equal(after.inspectionNote,inspectionNote)
  await act({...feedback,id})
  await assert.rejects(act({...feedback,id,brand:sibling}),denied)
  await assert.rejects(reelAction(pool,other,{...feedback,id}),denied)
  const metrics = await pool.query(`SELECT model,invoice_usd::float AS amount FROM model_usage
    WHERE owner_id=$1 AND brand_id=$2 AND stage='videos' AND model LIKE 'gemini-%' ORDER BY model`,[owner,brand])
  assert.deepEqual(metrics.rows,[{model:"gemini-3.5-flash-lite",amount:0.00132},{model:"gemini-omni-1.2-flash",amount:0.69519}])
  const rows = (await readUsage(pool,{owner})).filter(r => r.stage==="videos")
  const summary = summarizeCosts(rows)
  assert.equal(summary.calls,2)
  assert.equal(summary.unmeteredCalls,0)
  assert.deepEqual(summary.unpriced,[])
  assert.equal(summary.usd.toFixed(6),"0.696510")
  assert.deepEqual(summary.byModel.map(m=>[m.key,m.usd]),[["gemini-omni-1.2-flash",0.69519],["gemini-3.5-flash-lite",0.00132]])
  assert.deepEqual(summary.byBrand,[{key:brand,calls:2,usd:summary.usd,missingCalls:0}])
  assert.deepEqual(summary.byOwner,[{key:owner,calls:2,usd:summary.usd,missingCalls:0}])
  assert.deepEqual(await readUsage(pool,{owner:other}),[])
  assert.equal(after.chargedCredits,20)
  assert.equal((await view()).budget?.availableCredits,580)
  assert.deepEqual((await pool.query("SELECT delta FROM visual_credit_ledger WHERE video_job_id=$1",[id])).rows,[{delta:-20}])
  for (const table of ["social_publication_inputs","social_content_schedules","facebook_posts"])
    assert.equal((await pool.query("SELECT 1 FROM "+table)).rowCount,0)
  await act(profile)
  await act(direct())
  await tick()
  const memory = (calls[1]!.input as {memory:Record<string,unknown>[]}).memory
  assert.equal(memory.length,1)
  assert.equal(memory[0]?.inspectionNote, inspectionNote)
  assert.equal(memory[0]?.observed, feedback.observation)
  assert.equal(memory[0]?.feedback, feedback.feedback)
  assert.equal(memory[0]?.audience, feedback.audience)
  await act({...direct(),brand:sibling})
  await tick()
  assert.deepEqual((calls[2]!.input as {memory:unknown[]}).memory,[])
  assert.equal((await reelView(pool,owner,sibling)).signature,"")
})

test("an active account cannot use other brands, revoked access or unapproved modes",database,async t => {
  const {pool,act,photo} = await fixture(t)
  await act(profile)
  assert.equal((await reelView(pool,other,foreign)).items.length,0)
  await assert.rejects(reelView(pool,other,brand),denied)
  await assert.rejects(act({...profile,brand:foreign}),denied)
  await assert.rejects(act({...direct(),brand:foreign}),denied)
  for (const source of [foreign,sibling]) {
    const {generation} = await photo(source)
    await assert.rejects(act({...direct(),photoId:generation}),denied)
  }
  await assert.rejects(act({...profile,flowVoice:"@Voice: X"}),denied)
  await assert.rejects(act({...direct(),action:"publish"}),denied)
  await assert.rejects(act({...direct(),approve:"true"}),denied)
  await pool.query("UPDATE brand_profiles SET archived=true WHERE brand_id=$1",[brand])
  await assert.rejects(act(direct()),denied)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE workspace_id='ws-a'")
  await assert.rejects(act({...direct(),brand:sibling}),denied)
  assert.equal((await pool.query("SELECT 1 FROM reel_jobs")).rowCount,0)
})

test("a crash after claiming a paid call marks the outcome unknown without re-dispatch",database,async t => {
  const {pool,act,tick,calls,renders} = await fixture(t)
  await act(direct())
  await pool.query("UPDATE reel_jobs SET state='directing',updated_at=now()-interval '35 minutes' WHERE brand_id=$1",[brand])
  await act({...direct(),brand:sibling})
  await pool.query(`UPDATE reel_jobs SET state='rendering',updated_at=now()-interval '35 minutes',
    direction=$2::jsonb,omni_prompt='test',rendered_request_at=now()-interval '35 minutes' WHERE brand_id=$1`,
    [sibling,JSON.stringify(direction)])
  await tick()
  await tick()
  assert.equal(await tick(),false)
  const states = await pool.query("SELECT state FROM reel_jobs")
  assert.deepEqual(states.rows,[{state:"unknown"},{state:"unknown"}])
  assert.equal(calls.length,0)
  assert.equal(renders.length,0)
  assert.equal((await pool.query("SELECT 1 FROM reel_movies")).rowCount,0)
})

test("a low balance keeps the manual script and requires a fresh click even after a refill",database,async t=>{
  const {pool,act,tick,view,renders,photo} = await fixture(t)
  await act({...direct(),photoId:(await photo(brand)).generation})
  await tick()
  const id=(await view()).items[0]!.id
  await pool.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund,allowance_start)
    SELECT gen_random_uuid(),workspace_id,-581,'manual_adjustment','prior-use',fund,allowance_start
    FROM visual_credit_ledger WHERE workspace_id='ws-a' AND reason='subscription_allowance'`)
  const render={action:"render",brand,id,approve:true,credits:20}
  await assert.rejects(act(render),(e:unknown)=>e instanceof Error&&"status" in e&&e.status===402)
  assert.equal((await view()).items[0]?.state,"script")
  assert.equal((await view()).budget?.availableCredits,19)
  await pool.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund)
    VALUES(gen_random_uuid(),'ws-a',1,'credit_purchase','paid-credit','purchase')`)
  assert.equal(await tick(),false)
  assert.equal(renders.length,0)
  await act(render)
  await tick()
  assert.equal(renders.length,1)
  assert.equal((await view()).budget?.availableCredits,0)
  assert.equal((await view()).items[0]?.chargedCredits,20)
})

test("the director can access all current-week ideas and scripts across video formats",database,async t=>{
  const {pool,view}=await fixture(t)
  const items=Array.from({length:101},(_,i)=>({format:["reel","video","video_story"][i%3],title:"idea "+i,why:"test"}))
  await pool.query(`INSERT INTO cabinet_week_versions(brand_id,owner_id,week_start,source,reason,body,accepted)
    VALUES($1,$2,$3,'edited','test',$4,true)`,[brand,owner,currentWeek(),JSON.stringify({items})])
  await pool.query(`INSERT INTO reel_jobs(id,owner_id,brand_id,request_id,concept,goal,profile,state,direction,omni_prompt)
    SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),'idea '||n,'goal','{}','script','{}','script'
    FROM generate_series(0,100) n`,[owner,brand])
  const data=await view()
  assert.deepEqual(data.concepts.map(c=>c.concept),items.map(i=>i.title))
  assert.equal(data.items.length,101)
  assert.equal(data.budget?.availableCredits,600)
})

test("selections are ordered, idempotent, tenant-bound and immutable through render",database,async t=>{
  const {act,photo,tick,view,renders,pool}=await fixture(t)
  const [a,b,c,other]=await Promise.all([photo(brand,"red"),photo(brand,"green"),photo(brand),photo(sibling)])
  const {photoId:_,...base}=direct()
  const ids=[b.generation,c.generation,a.generation]
  for (const photoIds of [[],[...ids,a.generation],[a.generation,a.generation.toUpperCase()],[a.generation,other.generation],["bad"]])
    await assert.rejects(act({...base,photoIds}),denied)
  await assert.rejects(act({...base,photoId:null,photoIds:ids}),denied)
  await act({...base,photoIds:ids})
  await act({...base,photoIds:ids})
  await assert.rejects(act({...base,photoIds:[...ids].reverse()}),denied)
  await tick()
  const job=(await view()).items[0]!
  assert.deepEqual(job.photoIds,ids)
  const request={action:"render",brand,id:job.id,approve:true,credits:20}
  await assert.rejects(act({...request,photoIds:[ids[0]]}),denied)
  await act(request)
  await tick()
  assert.deepEqual(renders[0]?.photos?.map(p=>p.data),[b.content,c.content,a.content])
  assert.equal(renders.length,1)
  assert.equal((await pool.query("SELECT sum(delta)::int AS total FROM visual_credit_ledger WHERE video_job_id=$1",[job.id])).rows[0].total,-20)
})

test("a saved script needs references before debit, and losing one aborts the entire render",database,async t=>{
  const {act,photo,tick,view,renders,pool}=await fixture(t)
  await act(direct())
  await tick()
  const id=(await view()).items[0]!.id
  const request={action:"render",brand,id,approve:true,credits:20}
  await assert.rejects(act(request),denied)
  assert.equal((await pool.query("SELECT 1 FROM reel_credit_reservations")).rowCount,0)
  const a=await photo(brand),b=await photo(brand,"red")
  await act({...request,photoIds:[a.generation,b.generation]})
  await pool.query("DELETE FROM visual_assets WHERE generation_id=$1",[b.generation])
  await tick()
  assert.equal(renders.length,0)
  assert.equal((await view()).items[0]?.state,"failed")
  assert.equal((await pool.query("SELECT 1 FROM reel_credit_reservations")).rowCount,0)
  assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger WHERE video_job_id=$1",[id])).rowCount,0)
})
