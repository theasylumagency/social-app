import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { promisify } from "node:util"
import { Pool } from "pg"
import sharp from "sharp"
import { OmniError, type OmniInput } from "../src/infrastructure/omni"
import { inspectNormalizedVideo, inspectOmniVideo } from "../src/infrastructure/omni/mp4"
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
  const queue=(id:string,brand="a",selection=refs,brief=concept)=>reelTransaction(pool,async db=>{
    await db.query("SELECT 1 FROM workspaces WHERE id='w' FOR UPDATE")
    return startOrderMovie(db,"u",brand,id,brief,"goal",selection)
  })
  const current=(id:string,brief=concept)=>pool.query(`UPDATE weekly_planning_events SET payload=$1 WHERE run_id=$2`,
    [{id:order,workspace:"w",state:"working",activeMovie:id,items:[...refs.map((job,i)=>({id:"I"+i,job,status:"ready",type:"image"})),
      {type:"movie",job:id,concept:brief,goal:"goal",references:refs.map((_,i)=>"I"+i),status:"active"}]},run])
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
  await t.test("one 23s film with timed titles, mixed audio, one direction pass and two separately metered shots",async()=>{
    const speech="აქ იწყება ამბავი."
    const segments=[{seconds:15,speech,action:"ფოთოლი ეშვება."},{seconds:8,speech:"",action:"ფოთოლი ეცემა."}]
    const edit=JSON.stringify({script:speech,onScreenText:["ფინალი"],titleTimes:[{start:20,end:23}],segments})
    const start=async()=>{
      const id=randomUUID()
      assert.equal(await queue(id,"a",refs,edit),true)
      await current(id,edit)
      assert.deepEqual(await states(id),{state:"directing",held:46,debited:0})
      return id
    }
    const story=segments.map(({seconds,action,speech})=>({
      anchor:"ფოთოლი",shots:[{seconds,action,visual:"ბაღი.",sound:"ქარი."}],
      speech,delivery:speech?"ნელა":"",voice:speech?"დაბალი":"",signature:"ბუნება",review:"ნახე ფოთოლი.",
    }))
    const samples:Buffer[]=[]
    for (const [i,{seconds}] of segments.entries()) {
      const movie="source"+i+".mp4"
      await promisify(execFile)("/usr/bin/ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",
        "color=c="+(i?"red":"blue")+":s=720x1280:d="+seconds+":r="+(i?24:12),
        ...(!i?["-f","lavfi","-i","sine=frequency=440:duration="+seconds,"-c:a","aac"]:[]),
        "-threads","1","-c:v","libx264","-preset","ultrafast",movie],{cwd:dir,timeout:30_000})
      samples.push(await readFile(join(dir,movie)))
    }
    let directed=0
    const lengths:number[]=[]
    const providers={
      reason:async<T,>()=>{directed++;return {directions:story} as T},
      render:async({seconds,photos,prompt}:OmniInput)=>{
        const i=seconds===15?0:1
        assert.equal(photos?.length,3)
        assert.equal(prompt.includes(speech),i===0)
        assert.ok(!prompt.includes("ფინალი"))
        lengths.push(seconds!)
        const video=samples[i]!
        return {video,...inspectOmniVideo(video,seconds),usage:{total_input_tokens:50,total_output_tokens:5792*seconds!},costUsd:i?0.8:1.5}
      },
    }
    const id=await start()
    const execute=()=>runOrderMovie(pool,"u","a",id,providers)
    await Promise.all([execute(),execute()])
    await execute()
    assert.equal(directed,1)
    assert.deepEqual(lengths,[15,8])
    assert.deepEqual(await states(id),{state:"ready",held:0,debited:-46})
    const master=(await pool.query("SELECT content,seconds,cost_usd::float8 cost, profile->'studioDirections' directions FROM reel_movies m JOIN reel_jobs j ON j.id=m.job_id WHERE job_id=$1",[id])).rows[0]
    assert.deepEqual(inspectNormalizedVideo(master.content),{width:720,height:1280,seconds:23,audio:true})
    assert.deepEqual(master.directions,story)
    await writeFile(join(dir,"master.mp4"),master.content)
    const hasLettering=async(seconds:number)=>{
      const frame=await promisify(execFile)("/usr/bin/ffmpeg",["-nostdin","-v","error","-ss",String(seconds),
        "-threads","1","-i","master.mp4","-vf","crop=640:320:32:760,format=gray","-frames:v","1","-threads","1",
        "-f","rawvideo","-"],{cwd:dir,encoding:"buffer",timeout:10_000})
      assert.equal(frame.stdout.length,640*320)
      return frame.stdout.some(value=>value>200)
    }
    assert.equal(await hasLettering(17),false)
    assert.equal(await hasLettering(22),true)
    assert.equal(master.cost,2.3)
    assert.equal(master.seconds,23)
    assert.deepEqual((await pool.query("SELECT count(*)::int n,sum(invoice_usd)::float8 cost FROM model_usage WHERE id LIKE $1 AND outcome='ok'",["reel-video-"+id+"%"])).rows[0],{n:2,cost:2.3})

    // If the second paid request has an uncertain result, do not deliver
    // the first segment, debit a partial amount, or retry either request.
    const failed=await start()
    const interrupted={...providers,render:async(input:OmniInput)=>{
      if (input.seconds===8) throw new OmniError("transport")
      return providers.render(input)
    }}
    await runOrderMovie(pool,"u","a",failed,interrupted)
    await runOrderMovie(pool,"u","a",failed,providers)
    assert.deepEqual(await states(failed),{state:"unknown",held:0,debited:0})
    assert.equal((await pool.query("SELECT 1 FROM reel_movies WHERE job_id=$1",[failed])).rowCount,0)
    assert.deepEqual((await pool.query("SELECT outcome FROM model_usage WHERE id LIKE $1 ORDER BY id",["reel-video-"+failed+"%"])).rows,[{outcome:"ok"},{outcome:"failed"}])

    const mismatch=await start()
    await runOrderMovie(pool,"u","a",mismatch,{...providers,reason:async<T,>()=>({directions:[story[0],story[0]]} as T)})
    assert.deepEqual(await states(mismatch),{state:"failed",held:0,debited:0})
    assert.deepEqual(lengths,[15,8,15])
  })
  const invalid=randomUUID()
  assert.equal(await queue(invalid),true)
  await current(invalid)
  await pool.query("UPDATE visual_generations SET metadata='{}' WHERE id=$1",[refs[0]])
  await runOrderMovie(pool,"u","a",invalid,{reason,render})
  assert.deepEqual(await states(invalid),{state:"failed",held:0,debited:0})
  assert.equal(directed,2)
  assert.equal(calls,1)
})
