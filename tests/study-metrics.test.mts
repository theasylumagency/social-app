import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Pool } from "pg"
import { StudyStats } from "../src/app/cabinet/study-stats"
import { admitStudy, readStudyStats, recordFriendVisit, recordStudyShare, studyAdmin } from "../src/lib/brand/study-metrics"

const viewer={email:"Owner@EXAMPLE.test",emailVerified:true}
const visitor={browser:"temporary-cookie-hmac",network:"temporary-network-hmac"}
function configure(t: TestContext) {
  const admin=process.env.UNDA_STUDY_ADMINS, cap=process.env.UNDA_STUDY_DAILY_LIMIT
  process.env.UNDA_STUDY_ADMINS="other@example.test, owner@example.test"
  delete process.env.UNDA_STUDY_DAILY_LIMIT
  t.after(()=>{
    if(admin===undefined)delete process.env.UNDA_STUDY_ADMINS
    else process.env.UNDA_STUDY_ADMINS=admin
    if(cap===undefined)delete process.env.UNDA_STUDY_DAILY_LIMIT
    else process.env.UNDA_STUDY_DAILY_LIMIT=cap
  })
}
async function fixture(t: TestContext) {
  configure(t)
  const schema="test_study_stats_"+randomUUID().replaceAll("-","")
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  await admin.query("CREATE SCHEMA "+schema)
  const db=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await db.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(n=>n.endsWith(".sql")).sort())await db.query(await readFile(new URL(file,path),"utf8"))
  return db
}

test("analytics denies by default, requires exact verified address and does no unauthorized query", async t=>{
  configure(t)
  assert.ok(studyAdmin(viewer))
  assert.equal(studyAdmin({...viewer,email:"prefix-owner@example.test"}),false)
  assert.equal(studyAdmin({...viewer,emailVerified:false}),false)
  delete process.env.UNDA_STUDY_ADMINS
  assert.equal(studyAdmin(viewer),false)
  assert.equal(await StudyStats({pool:{} as Pool,user:viewer}),null)
})

const skip=!process.env.DATABASE_URL
test("friend visits are deduplicated, attributed only to verified new accounts, and safe after upgrading", {skip},async t=>{
  const db=await fixture(t)
  await db.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('old','Old','old@example.test',true)`)
  await Promise.all([recordFriendVisit(db,visitor),recordFriendVisit(db,visitor)])
  await recordFriendVisit(db,visitor,"old")
  await db.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('new','New','new@example.test',false);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','new');
    INSERT INTO free_studies(owner_id,workspace_id,status,input,result,attempt_id,completed_at,duration_ms)
      VALUES('new','w','ready','{"name":"Private brand"}','{}',gen_random_uuid(),now(),1234)`)
  await recordFriendVisit(db,visitor,"new")
  assert.equal((await readStudyStats(db,viewer))?.registered,0)
  await db.query(`UPDATE auth_user SET "emailVerified"=true WHERE id='new'`)
  await recordFriendVisit(db,{...visitor,browser:"different"},"new")
  assert.equal((await readStudyStats(db,viewer))?.registered,0)
  await Promise.all([recordFriendVisit(db,visitor,"new"),recordFriendVisit(db,visitor,"new")])
  assert.equal(await recordStudyShare(db,"old","click"),false)
  assert.equal(await recordStudyShare(db,"new","other" as "copy"),false)
  for (const action of ["click","copy","share"] as const) assert.equal(await recordStudyShare(db,"new",action),true)
  await db.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end)
    VALUES('o','w','solo','month',1,'approved',now(),now()+interval '1 month')`)
  assert.equal(await recordStudyShare(db,"new","copy"),false)
  const stats=await readStudyStats(db,viewer)
  assert.ok(stats)
  assert.equal(stats.visits,1)
  assert.equal(stats.registered,1)
  assert.equal(stats.linked,1)
  assert.equal(stats.linked_studies,1)
  assert.equal(stats.converted,1)
  assert.equal(stats.average_ms,1234)
  assert.equal(stats.shares,1)
  assert.equal(stats.copies,1)
  assert.equal(stats.clicks,1)
  const html=renderToStaticMarkup(await StudyStats({user:viewer,pool:db}))
  assert.match(html,/კვლევიდან გამოწერამდე/)
  assert.doesNotMatch(html,/Private brand|@example|temporary-cookie|temporary-network/i)
  await db.query("UPDATE sandbox_checkouts SET demo_refund_at=now()")
  assert.equal((await readStudyStats(db,viewer))?.linked,0)
})

test("shared networks remain usable, concurrent bursts pause only temporarily, daily guard and retention", {skip},async t=>{
  const db=await fixture(t)
  const allowed=await Promise.all(Array.from({length:12},(_,i)=>admitStudy(db,String(i),visitor)))
  assert.equal(allowed.filter(Boolean).length,10)
  assert.equal(await admitStudy(db,"other",{...visitor,browser:"another"}),true)
  assert.equal((await readStudyStats(db,viewer))?.repeat_network,10)
  assert.equal((await readStudyStats(db,viewer))?.repeat_browser,9)
  const raw=await db.query("SELECT * FROM study_windows")
  assert.doesNotMatch(JSON.stringify(raw.rows),/temporary-cookie|temporary-network|another/)
  await db.query("UPDATE study_windows SET observed_at=now()-interval '25 hours'")
  assert.equal(await admitStudy(db,"later",visitor),true)
  assert.equal((await db.query("SELECT * FROM study_windows")).rowCount,1)
  process.env.UNDA_STUDY_DAILY_LIMIT="12"
  assert.equal(await admitStudy(db,"paused",visitor),false)
  assert.equal((await readStudyStats(db,viewer))?.slowed,3)
  assert.equal((await db.query("SELECT * FROM free_studies")).rowCount,0)
})
