import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {execFileSync} from "node:child_process"
import {readFile,readdir} from "node:fs/promises"
import test from "node:test"
import {Pool} from "pg"
import {originalFlow} from "../src/infrastructure/web/original-flow"
import {runOriginalTick} from "../src/worker/originals"
import {partSize} from "../src/infrastructure/postgres/original-store"

test("private originals: sequential chunks, real normalization, consent, scoped reads, deletion and no automatic charges",
  {skip:!process.env.DATABASE_URL},async t=>{
  const schema="upload_"+randomUUID().replaceAll("-","")
  const url=new URL(process.env.DATABASE_URL!)
  const admin=new Pool({connectionString:url.href})
  await admin.query("CREATE SCHEMA "+schema)
  url.searchParams.set("options","-c search_path="+schema)
  const pool=new Pool({connectionString:url.href})
  t.after(async()=>{
    await pool.end()
    try{await admin.query("DROP SCHEMA "+schema+" CASCADE")}finally{await admin.end()}
  })
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  for(const [k,v] of Object.entries({UNDA_ACCESS_MODE:"closed-beta",META_TRIAL_OWNER_ID:"pilot",SOCIAL_PUBLISHING_ENABLED:"false",
      BILLING_MODE:"flitt-sandbox",META_TRIAL_ENABLED:"false"})){
    const old=process.env[k];process.env[k]=v
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old})
  }
  const dir=new URL("../db/migrations/",import.meta.url)
  for(const name of (await readdir(dir)).filter(n=>n.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(name,dir),"utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('pilot','Pilot','test@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('shared','pilot');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      VALUES ('order','shared','studio','year',699000,'approved',now()-interval '2 days',now()+interval '363 days','studio','year',now());
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('a','shared',now()),('b','shared',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('a','სახელოსნო'),('b','მეორე');
    INSERT INTO reel_worker(owner_id,last_seen) VALUES ('pilot',now())`)
  const request=(action:string,data?:object,brand="a",owner="pilot",range="")=>{
    const headers=new Headers()
    if(range)headers.set("range",range)
    if(data)headers.set("content-type",Buffer.isBuffer(data)?"application/octet-stream":"application/json")
    return originalFlow(new Request("https://app.unda.pro/cabinet/brand?brand="+brand+"&original="+action,
      {headers,...(data?{method:"POST",body:Buffer.isBuffer(data)?Uint8Array.from(data):JSON.stringify(data)}:{})}),pool,owner,"session")
  }
  assert.equal((await request("list",undefined,"a","stranger")).status,403)
  const args={title:"ტესტი",aiGenerated:false,size:partSize+3,rights:true}
  assert.equal((await request("begin",{...args,rights:false})).status,400)
  assert.equal((await request("begin",{...args,size:67108865})).status,413)
  const invalid=await (await request("begin",args)).json()
  const part="chunk&id="+invalid.id+"&index="
  assert.equal((await request(part+"1",Buffer.alloc(3))).status,409)
  assert.equal((await request(part+"0",Buffer.alloc(partSize),"b")).status,409)
  assert.equal((await request(part+"0",Buffer.alloc(partSize))).status,200)
  assert.equal((await request(part+"0",Buffer.alloc(partSize))).status,409)
  assert.equal((await request("finish",invalid)).status,409)
  assert.equal((await request(part+"1",Buffer.alloc(3))).status,200)
  assert.equal((await request("finish",invalid)).status,202)
  await runOriginalTick(pool,"pilot")
  assert.equal((await request("status&task=finish&id="+invalid.id)).status,422)
  const film=execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=c=red:s=180x320:r=10:d=4",
    "-threads","1","-c:v","libx264","-f","mp4","-movflags","frag_keyframe+empty_moov","pipe:1"])
  // Re-mux the synthetic input into a standard seekable phone file for validation.
  const {mkdtemp,rm}=await import("node:fs/promises")
  const {tmpdir}=await import("node:os")
  const {join}=await import("node:path")
  const folder=await mkdtemp(join(tmpdir(),"original-test-"))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const path=join(folder,"test.mp4")
  execFileSync("ffmpeg",["-v","error","-i","pipe:0","-c","copy",path],{input:film})
  const bytes=await readFile(path)
  const {id}=await (await request("begin",{...args,size:bytes.length})).json()
  assert.equal((await request("chunk&id="+id+"&index=0",bytes)).status,200)
  assert.equal((await request("finish",{id})).status,202)
  assert.equal((await request("finish",{id})).status,409)
  let calls=0
  const analyze=async(_:Buffer,context:string)=>{
    calls++
    assert.match(context,/სახელოსნო/)
    return {summary:"ვიდეო",facebook:"ტექსტი",instagram:"ტექსტი",recommendation:"გადაამოწმე",hold:true,
      costUsd:0.001,usage:{total_input_tokens:40,total_output_tokens:20}}
  }
  await runOriginalTick(pool,"pilot",{analyze})
  assert.equal(calls,0)
  const status=await request("status&task=finish&id="+id)
  assert.equal(status.status,200)
  const {video}=await status.json()
  assert.equal(video.id,id)
  assert.equal(video.aiGenerated,false)
  assert.equal(video.analysis,null)
  assert.equal((await request("video&id="+id,undefined,"b")).status,404)
  assert.equal((await request("video&id="+id,undefined,"a","pilot","bytes=2-5")).status,206)
  assert.equal((await request("analyze",{id})).status,400)
  assert.equal((await request("analyze",{id,consent:true})).status,202)
  assert.equal((await request("analyze",{id,consent:true})).status,409)
  await runOriginalTick(pool,"pilot",{analyze})
  await runOriginalTick(pool,"pilot",{analyze})
  assert.equal(calls,1)
  assert.equal((await (await request("status&task=analyze&id="+id)).json()).video.analysis.hold,true)
  assert.equal((await request("draft",{id,caption:"",destination:"facebook-reel"})).status,400)
  assert.equal((await request("draft",{id,caption:"",destination:"facebook-reel",reviewed:true})).status,409)
  for(const table of ["direct_channel_jobs","visual_credit_ledger","reel_jobs","brand_video_chunks"]){
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM "+table)).rows[0].n,0)
  }
  assert.equal((await request("remove",{id},"b")).status,404)
  assert.equal((await request("remove",{id})).status,200)
  assert.equal((await request("video&id="+id)).status,404)
})
