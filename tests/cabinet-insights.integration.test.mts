import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { currentWeek } from "../src/application/dashboard/model"
import { cabinetInsights, cabinetRecommendations } from "../src/infrastructure/postgres/cabinet-insights-store"

test("cabinet review respects live checkout, preserves plans and hides owner-only case fields from recommendations", {skip: !process.env.DATABASE_URL}, async t => {
  const prior = process.env.BILLING_MODE
  process.env.BILLING_MODE = "flitt-sandbox"
  t.after(() => { if (prior) process.env.BILLING_MODE = prior; else delete process.env.BILLING_MODE })
  const admin = new Pool({connectionString:process.env.DATABASE_URL})
  const schema = "test_insights_" + randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({connectionString:process.env.DATABASE_URL, options:"-c search_path=" + schema})
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end() })
  const path = new URL("../db/migrations/",import.meta.url)
  for (const file of (await readdir(path)).filter(s=>s.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(file,path),"utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','u');
    INSERT INTO brands(id,created_at,workspace_id) VALUES ('a',now(),'w'),('b',now(),'w');
    INSERT INTO brand_profiles(brand_id,name) VALUES ('a','One'),('b','Two');
    INSERT INTO brand_work_notes VALUES ('a','strategy','all','existing plan',now());
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
  `)
  const week = currentWeek()
  const request = (input?: object, user = "u", brand = "a") => {
    const data = new FormData()
    data.set("id",brand)
    data.set("week",week)
    data.set("action",input ? "insights.save" : "insights.read")
    if (input) data.set("payload",JSON.stringify(input))
    return cabinetInsights(pool, user, data)
  }
  const inquiry = { channel:"instagram", caseRef:"case-01234567", contactRef:"contact-abcd1234", product:"owner product", privateSummary:"owner question", source:"event", followUp:"pending", question:"size" }
  const location = { channel:"instagram", profileUrl:"https://www.instagram.com/example/", confirmed:true, asOf:"2025-04-07", countries:[{name:"Georgia",value:25}], cities:[{name:"Tbilisi",value:18}], unit:"percent", source:"client_screenshot" }
  const payload = { inquiries:[inquiry], followerLocations:[location] }
  assert.equal((await request(payload,"other")).status,403)
  assert.equal((await request({...payload, observations:[]})).status,422)
  assert.equal((await request({ followerLocations:[{...location, source:"authorized_api"}] })).status,422)
  assert.equal((await request(payload)).status,200)
  const response = await request()
  assert.match(response.headers.get("cache-control")!, /private, no-store/)
  const data = await response.json()
  assert.equal(data.inquiries[0].privateSummary,"owner question")
  assert.equal((await request(payload)).status,409)
  const recommendations = await cabinetRecommendations(pool,"u","a",week)
  assert.equal(recommendations.length,1)
  assert.equal(recommendations[0]?.pending,1)
  assert.equal(recommendations[0]?.logged,1)
  assert.ok(recommendations[0]?.advice.some(text=>text.includes("ზომებით")))
  assert.doesNotMatch(JSON.stringify(recommendations),/owner question|owner product|01234567|abcd1234|instagram.com/)
  assert.deepEqual(recommendations[0]?.places,["Georgia · 25%", "Tbilisi · 18%"])
  const revision = { expectedReviewedAt:data.reviewedAt, inquiries:[{...inquiry, followUp:"answered"}] }
  const saves = await Promise.all([request(revision),request(revision)])
  assert.deepEqual(saves.map(s=>s.status).sort(),[200,409])
  assert.equal((await cabinetRecommendations(pool,"u","a",week))[0]?.pending,0)
  assert.deepEqual(await cabinetRecommendations(pool,"u","b",week),[])
  assert.deepEqual(await cabinetRecommendations(pool,"other","a",week),[])
  assert.equal((await pool.query("SELECT body FROM brand_work_notes")).rows[0].body,"existing plan")
  assert.equal((await pool.query("SELECT * FROM workspace_subscriptions")).rowCount,0)
  await pool.query("UPDATE brand_profiles SET archived=true WHERE brand_id='a'")
  assert.equal((await request()).status,403)
  assert.equal((await request(payload)).status,403)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()")
  assert.equal((await request(payload,"u","b")).status,403)
  assert.equal((await pool.query("SELECT demo_expired_at FROM sandbox_checkouts")).rows[0].demo_expired_at,null)
})
