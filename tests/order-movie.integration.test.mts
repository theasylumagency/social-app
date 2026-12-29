import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { promisify } from "node:util"
import { Pool } from "pg"
import sharp from "sharp"
import { OmniError } from "../src/infrastructure/omni"
import { inspectOmniVideo } from "../src/infrastructure/omni/mp4"
import { runOrderMovie, startOrderMovie } from "../src/infrastructure/postgres/order-movie"
import { reelTransaction } from "../src/infrastructure/postgres/reel-store"

test("one approved batch clip, private references, exact titles, single settlement, failures release reservations",
    {skip:!process.env.DATABASE_URL}, async t=>{
  const old=process.env.BILLING_MODE
  process.env.BILLING_MODE="flitt-sandbox"
  t.after(()=>{ if(old===undefined)delete process.env.BILLING_MODE;else process.env.BILLING_MODE=old })
  const schema="test_order_film_"+randomUUID().replaceAll("-","")
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  await admin.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{ await pool.end(); await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end() })
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(f=>f.endsWith(".sql")).sort())await pool.query(await readFile(new URL(file,path),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','u');
    INSERT INTO brands(id,created_at,workspace_id) VALUES('a',now(),'w'),('b',now(),'w');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
  `)
  const run=randomUUID(),order=randomUUID(),refs=[randomUUID(),randomUUID(),randomUUID()]
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,'u','a',date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date,1,'ready','ready','{}')`,[run])
  const photo=await sharp({create:{width:90,height:160,channels:3,background:"white"}}).webp().toBuffer()
  for (const id of refs) {
    await pool.query(`INSERT INTO visual_generations(id,request_id,workspace_id,brand_id,request_fingerprint,prompt,model,quality,
      aspect_ratio,request_kind,status,completed_at,metadata) VALUES($1,$1,'w','a','img','test','mock','low','9:16','generate','succeeded',now(),$2)`,
      [id,{orderId:order}])
    await pool.query("INSERT INTO visual_assets(generation_id,content,width,height) VALUES($1,$2,90,160)",[id,photo])
  }
  const script="", concept=JSON.stringify({script,treatment:"შენელებული მოძრაობა",scene:"ფოთოლი",shots:["ფოთოლი ეშვება."],
    onScreenText:["პირველი <კადრი>","მეორე & კადრი"]})
  const queue=(id:string,brand="a",selection=refs)=>reelTransaction(pool,async db=>{
    await db.query("SELECT 1 FROM workspaces WHERE id='w' FOR UPDATE")
    return startOrderMovie(db,"u",brand,id,concept,"goal",selection)
  })
  const current=(id:string)=>pool.query(`UPDATE weekly_planning_events SET payload=$1 WHERE run_id=$2`,
    [{id:order,workspace:"w",state:"working",activeMovie:id,items:[...refs.map((job,i)=>({id:"I"+i,job,status:"ready",type:"image"})),
      {type:"movie",job:id,concept,goal:"goal",references:refs.map((_,i)=>"I"+i),status:"active"}]},run])
  await pool.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'studio-order','{}')",[run])
  const job=randomUUID()
  assert.equal(await queue(job,"b"),false)
  assert.equal(await queue(job),true)
  await current(job)
  assert.equal(await queue(randomUUID()),false)
  const states=async(id:string)=>(await pool.query(`SELECT state, 
    coalesce((SELECT sum(credits)::int FROM reel_credit_reservations WHERE job_id=$1),0) AS held,
    coalesce((SELECT sum(delta)::int FROM visual_credit_ledger WHERE video_job_id=$1),0) AS debited
    FROM reel_jobs WHERE id=$1`,[id])).rows[0]
  assert.deepEqual(await states(job),{state:"directing",held:20,debited:0})

  const dir=await mkdtemp(join(tmpdir(),"test-studio-titles-"))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await promisify(execFile)("/usr/bin/ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","color=c=blue:s=720x1280:d=10:r=12",
    "-threads","1","-c:v","libx264","-pix_fmt","yuv420p","-preset","ultrafast","test.mp4"],{cwd:dir,timeout:30_000})
  const video=await readFile(join(dir,"test.mp4"))
  let calls=0, directed=0
  const reason=async <T,>()=>{
    directed++
    return {anchor:"ფოთოლი",shots:[{seconds:10,action:"ფოთოლი ეშვება.",visual:"ბაღი.",sound:"ქარი."}],
      speech:"",delivery:"",voice:"",signature:"ბუნება",review:"ნახე ფოთოლი."} as T
  }
  const render=async()=>{
    calls++
    return {video,...inspectOmniVideo(video),usage:{total_input_tokens:50,total_output_tokens:57920},costUsd:1}
  }
  const execute=()=>runOrderMovie(pool,"u","a",job,{reason,render})
  await Promise.all([execute(),execute()])
  await execute()
  assert.equal(directed,1)
  assert.equal(calls,1)
  assert.deepEqual(await states(job),{state:"ready",held:0,debited:-20})
  const clip=(await pool.query("SELECT content FROM reel_movies WHERE job_id=$1",[job])).rows[0].content
  assert.notDeepEqual(clip,video)
  assert.equal(inspectOmniVideo(clip).seconds,10)
  assert.equal((await pool.query("SELECT step FROM model_usage WHERE stage='videos' AND outcome='ok'")).rowCount,1)
  const interrupted=randomUUID()
  assert.equal(await queue(interrupted),true)
  await current(interrupted)
  await runOrderMovie(pool,"u","a",interrupted,{reason,render:async()=>{throw new OmniError("transport")}})
  assert.deepEqual(await states(interrupted),{state:"unknown",held:0,debited:0})
  await runOrderMovie(pool,"u","a",interrupted,{reason,render})
  const invalid=randomUUID()
  assert.equal(await queue(invalid),true)
  await current(invalid)
  await pool.query("UPDATE visual_generations SET metadata='{}' WHERE id=$1",[refs[0]])
  await runOrderMovie(pool,"u","a",invalid,{reason,render})
  assert.deepEqual(await states(invalid),{state:"failed",held:0,debited:0})
  assert.equal(directed,2)
  assert.equal(calls,1)
})
