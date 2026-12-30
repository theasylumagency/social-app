import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { readVideoBudget, reserveVideoCredits } from "../src/infrastructure/postgres/video-credit-store"

test("a timed movie reserves the exact quote under lock and settles once across funds",
  {skip:!process.env.DATABASE_URL},async t=>{
  const old=process.env.BILLING_MODE
  process.env.BILLING_MODE="flitt-sandbox"
  t.after(()=>{if(old===undefined)delete process.env.BILLING_MODE;else process.env.BILLING_MODE=old})
  const schema="test_timed_credits_"+randomUUID().replaceAll("-","")
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  await admin.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(f=>f.endsWith(".sql")).sort())await pool.query(await readFile(new URL(file,path),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','u');
    INSERT INTO brands(id,created_at,workspace_id) VALUES('a',now(),'w'),('b',now(),'w');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
    INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
      VALUES(gen_random_uuid(),'u','b',date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date,1,'ready','ready','{}');
    INSERT INTO weekly_post_batches(run_id,status,step,payload)
      SELECT id,'ready','ready','{"outline":{"posts":[{"format":"image","dayOffset":6}]}}' FROM weekly_planning_runs;
  `)
  const budget=async()=> (await readVideoBudget(pool,"u","a"))!
  const initial=await budget()
  const floor=initial.reserve.total
  assert.ok(floor>0)
  const buy=(n:number)=>pool.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund)
    VALUES(gen_random_uuid(),'w',$1,'credit_purchase',$2,'purchase')`,[n,randomUUID()])
  await pool.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund,allowance_start)
    SELECT gen_random_uuid(),'w',$1,'manual_adjustment','setup','allowance',allowance_start
    FROM visual_credit_ledger WHERE fund='allowance'`,[19-initial.includedCredits])
  await buy(floor+26)
  const create=async(brand:string,seconds:number[],studio=true)=>{
    const id=randomUUID()
    const concept=JSON.stringify({script:"",onScreenText:[],segments:seconds.map(seconds=>({seconds,action:"ბაღი.",speech:""}))})
    await pool.query(`INSERT INTO reel_jobs(id,request_id,owner_id,brand_id,concept,goal,profile)
      VALUES($1,$1,'u',$2,$3,'goal',$4)`,[id,brand,concept,{studioOrder:studio}])
    return id
  }
  async function reserve(id:string,brand="a"){
    const db=await pool.connect()
    try{
      await db.query("BEGIN")
      const ok=await reserveVideoCredits(db,"u",brand,id)
      await db.query("COMMIT")
      return ok
    }catch(e){await db.query("ROLLBACK");throw e}finally{db.release()}
  }
  const main=await create("a",[15,8])
  assert.equal((await budget()).availableCredits,floor+45)
  assert.equal(await reserve(main),false)
  await buy(1)
  assert.deepEqual(await Promise.all([reserve(main),reserve(main)]),[true,true])
  assert.equal((await budget()).availableCredits,floor)
  const other=await create("b",[3])
  assert.equal(await reserve(other,"b"),false)
  const rows=await pool.query("SELECT fund,credits FROM reel_credit_reservations ORDER BY fund")
  assert.deepEqual(rows.rows,[{fund:"allowance",credits:19},{fund:"purchase",credits:27}])
  await pool.query(`UPDATE reel_jobs SET state='ready',direction='{}',omni_prompt='film',rendered_request_at=now(),seconds=23 WHERE id=$1`,[main])
  await pool.query("INSERT INTO reel_movies(job_id,content) VALUES($1,$2)",[main,Buffer.alloc(128)])
  assert.equal(await reserve(main),false)
  assert.equal((await budget()).availableCredits,floor)
  await buy(6)
  assert.equal(await reserve(other,"b"),true)
  assert.equal((await budget()).availableCredits,floor)
  await pool.query("UPDATE reel_jobs SET state='unknown' WHERE id=$1",[other])
  assert.equal((await budget()).availableCredits,floor+6)
  // Prose on a non-studio job cannot opt into a lower fee.
  const legacy=await create("b",[3],false)
  assert.equal(await reserve(legacy,"b"),false)
  await buy(14)
  assert.equal(await reserve(legacy,"b"),true)
  assert.equal((await budget()).availableCredits,floor)
  const invalid=await create("a",[16])
  await buy(50)
  assert.equal(await reserve(invalid),false)
  const charges=await pool.query("SELECT fund,delta FROM visual_credit_ledger WHERE reason='video_success' ORDER BY fund")
  assert.deepEqual(charges.rows,[{fund:"allowance",delta:-19},{fund:"purchase",delta:-27}])
})
