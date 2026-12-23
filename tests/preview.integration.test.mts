import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile} from "node:fs/promises"
import {Pool} from "pg"
import {preview,homeState,claim,getPending,purgeGuests} from "../src/lib/preview/store"
import {domain,publicIPv4,summarize} from "../src/lib/preview/website"

test("preview accepts public sites, discards paths, excludes local targets and requires evidence",()=>{
  assert.equal(domain("https://www.unda.pro/social"),"unda.pro")
  for (const bad of ["127.0.0.1","http://localhost","https://a.example.com?key=hi","file:///etc/passwd","https://unsafe.local"])assert.throws(()=>domain(bad))
  for (const local of ["10.1.1.1","192.168.1.1","::1","169.254.1.1","127.0.0.1"])assert.equal(publicIPv4(local),false)
  assert.equal(publicIPv4("1.1.1.1"),true)
  assert.throws(()=>summarize(Buffer.from("<title>Just a moment</title>"),"https://unda.pro/"))
  const info=summarize(Buffer.from('<title>თიხა</title><meta name="description" content="ხელნაკეთი ჭიქები მცხეთაში"><h2>კერამიკა</h2>'),"https://unda.pro/")
  assert.deepEqual(info.topics,["კერამიკა"])
})
test("guest handoff, one-week cooldown, no double spend, two lifetime credits and owner isolation",{skip:!process.env.DATABASE_URL},async t=>{
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  const schema="test_preview_"+randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  await pool.query("CREATE TABLE auth_user(id text primary key); CREATE TABLE workspaces(id text primary key,owner_user_id text unique)")
  await pool.query("CREATE TABLE brands(id text primary key,workspace_id text references workspaces(id))")
  for(const file of ["0020_authenticated_sandbox","0021_account_previews","0022_workspace_access","0023_flitt_test_merchant","0037_personal_offers"])await pool.query(await readFile(new URL("../db/migrations/"+file+".sql",import.meta.url),"utf8"))
  let calls=0
  const reader=async (name:string)=>{calls++;return {name,url:"https://"+name,description:"sample",topics:[],contact:false}}
  const v={browser:"own",network:"one"}
  const run=(website:string,user:string|null=null)=>preview(pool,user,v,website,reader)
  const [id,id2]=await Promise.all([run("unda.pro"),run("www.unda.pro")])
  assert.equal(id,id2);assert.equal(calls,1)
  await assert.rejects(run("two.ge"),/quota/)
  assert.equal((await getPending(pool,v.browser))?.id,id)
  await assert.rejects(claim(pool,"other","wrong",id))
  assert.equal(await claim(pool,"me",v.browser,id),id)
  await assert.rejects(claim(pool,"other",v.browser,id))
  await assert.rejects(run("two.ge"),/quota/)
  assert.equal((await homeState(pool,"me")).remaining,2)
  await assert.rejects(preview(pool,"me",v,"fail.ge",async()=>{throw Error("unavailable")}))
  assert.equal((await homeState(pool,"me")).remaining,2)
  await run("two.ge","me")
  const picks=await Promise.allSettled([run("three.ge","me"),run("four.ge","me")])
  assert.equal(picks.filter(x=>x.status==="fulfilled").length,1)
  assert.equal((await homeState(pool,"me")).remaining,0)
  assert.equal((await homeState(pool,"other")).list.length,0)
  assert.equal(await run("unda.pro","me"),id)
  await pool.query("UPDATE preview_visits SET expires_at=now()-interval '1 second'")
  await run("five.ge")
  await pool.query("UPDATE business_previews SET created_at=now()-interval '8 days'")
  await pool.query("UPDATE preview_visits SET expires_at=now()-interval '1 second'")
  await purgeGuests(pool)
  assert.equal((await pool.query("SELECT * FROM preview_visits")).rowCount,0)
  assert.equal((await pool.query("SELECT * FROM business_previews WHERE workspace_id IS NULL")).rowCount,0)
  assert.equal((await homeState(pool,"me")).list.length,3)
  await pool.query("INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_end) SELECT 'paid',id,'solo','month',1,'approved',now()+interval '1 day' FROM workspaces WHERE owner_user_id='other'")
  const before=calls
  await assert.rejects(run("paid.ge","other"),/quota/)
  assert.equal(calls,before)
})
