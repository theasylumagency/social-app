import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile,readdir } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { processSiteRequest, readSiteRequests, type Offer } from "../src/lib/brand/site-requests"
import type { Membership } from "../src/lib/billing/orders"
import type { Profile } from "../src/lib/billing/workspace"

test("site requests enforce one Single annual slot per workspace and a reversible pre-work decision",{skip:!process.env.DATABASE_URL},async t=>{
  const schema="site_test_"+randomUUID().replaceAll("-","")
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  await admin.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(n=>n.endsWith(".sql")).sort())await pool.query(await readFile(new URL(file,path),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('u','First','first@example.test',true),('v','Other','other@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','u'),('x','v');
    INSERT INTO brands(id,created_at,workspace_id) VALUES('a',now(),'w'),('b',now(),'w'),('c',now(),'x');
    INSERT INTO brand_profiles(brand_id,name,site_state,website,archived) VALUES
      ('a','One','none','',false),('b','Two','existing','https://example.com/path?utm=test',true),('c','Other','none','',false);
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES('o','w','solo','year',249000,'approved',now(),now()+interval '1 year','solo','year'),
            ('p','x','solo','year',249000,'approved',now(),now()+interval '1 year','solo','year');
  `)
  const read=async(id:string)=>{
    const m=(await pool.query<Membership>("SELECT * FROM sandbox_checkouts WHERE workspace_id='w' AND state='approved'")).rows[0]!
    const profile=(await pool.query<Profile>("SELECT *,brand_id AS id FROM brand_profiles WHERE brand_id=$1",[id])).rows[0]!
    return readSiteRequests(pool,"u",profile,m)
  }
  const submit=(id:string,offer:Offer,owner="u",action="site.request",note="თემა")=>{
    const data=new FormData()
    for(const [k,v] of Object.entries({id,kind:offer.kind,request:offer.key,action,note}))data.set(k,v)
    return processSiteRequest(pool,owner,data)
  }
  const cancel=(id:string,offer:Offer,owner="u")=>submit(id,offer,owner,"site.cancel")
  const initial=(await read("a")).offers.find(o=>o.kind==="site")!
  assert.ok(initial)
  assert.equal(await submit("a",initial,"v"),false)
  assert.equal(await submit("c",initial),false)
  assert.equal(await submit("a",initial,"u","site.request","ა".repeat(801)),false)
  assert.equal(await submit("a",{...initial,kind:"analytics"}),false)
  await pool.query("UPDATE brand_profiles SET site_state='building' WHERE brand_id='a'")
  assert.equal(await submit("a",initial),false)
  await pool.query("UPDATE brand_profiles SET site_state='none' WHERE brand_id='a'")
  assert.deepEqual(await Promise.all([submit("a",initial),submit("a",initial)]),[true,true])
  assert.equal((await pool.query("SELECT count(*) FROM cabinet_site_requests")).rows[0].count,"1")
  assert.equal(await submit("a",initial,"u","site.request","changed"),false)
  assert.equal(await cancel("a",initial,"v"),false)
  assert.equal(await cancel("b",initial),false)
  await pool.query("UPDATE brand_profiles SET archived=NOT archived WHERE brand_id IN ('a','b')")
  assert.equal(await cancel("a",initial),false)
  const b=await read("b")
  assert.equal(b.reserved,true)
  assert.equal(b.entries.length,0)
  assert.deepEqual(b.offers.map(o=>o.kind),["analytics","estimate"])
  const help=b.offers[0]!
  assert.equal(await submit("b",help),true)
  assert.equal((await pool.query("SELECT site_host FROM cabinet_site_requests WHERE kind='analytics'")).rows[0].site_host,"example.com")
  await pool.query("UPDATE cabinet_site_requests SET status='working' WHERE kind='analytics'")
  assert.equal(await cancel("b",help),false)
  await pool.query("UPDATE brand_profiles SET archived=NOT archived WHERE brand_id IN ('a','b')")
  assert.equal(await cancel("a",initial),true)
  assert.equal(await submit("a",initial),false)
  const fresh=(await read("a")).offers.find(o=>o.kind==="site")!
  assert.notEqual(fresh.key,initial.key)
  assert.equal(await submit("a",fresh),true)
  await pool.query("UPDATE cabinet_site_requests SET status='completed' WHERE id=$1",[fresh.key])
  assert.equal(await cancel("a",fresh),false)
  assert.deepEqual((await read("a")).offers.map(o=>o.kind),["estimate"])
  await pool.query("UPDATE sandbox_checkouts SET cycle_start=cycle_start-interval '1 day' WHERE id='o'")
  const newCycle=(await read("a")).offers.find(o=>o.kind==="site")!
  assert.ok(newCycle)
  await pool.query("UPDATE sandbox_checkouts SET access_period='month',next_period='year',next_plan='solo' WHERE id='o'")
  assert.equal(await submit("a",newCycle),false)
  const estimate=(await read("a")).offers.find(o=>o.kind==="estimate")!
  await pool.query("UPDATE sandbox_checkouts SET refund_requested_at=now() WHERE id='o'")
  assert.equal(await submit("a",estimate),false)
  await pool.query("UPDATE sandbox_checkouts SET refund_requested_at=NULL,cycle_end=now(),demo_renew=false WHERE id='o'")
  assert.equal(await submit("a",estimate),false)
})
