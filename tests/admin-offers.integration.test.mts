import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { monthRange } from "../src/application/admin-console/model"
import { MoneyView } from "../src/app/admin/views"
import { listPeople, readLastDay, readLog, readMoney, readMonthCosts, readPerson, readToday } from "../src/infrastructure/postgres/admin-console-store"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { socialDeliveryFixture } from "./social-delivery-fixture"

test("the admin separates BOG charges, free service and simulated checkouts in all reports", async t => {
  const { pool } = await socialDeliveryFixture(t)
  const month = monthRange(null)
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
    ('gift','Gift','gift@example.org',true),('demo','Demo','demo@example.org',true)`)
  const { workspaceId } = await ensurePersonalWorkspace(pool, "demo")
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
    VALUES('test',$1,'solo','month',24900,'approved',now(),now()+interval '1 month','solo','month',now())`, [workspaceId])
  const create = async (owner: string, amount: number) => {
    const { workspaceId } = await ensurePersonalWorkspace(pool, owner)
    const id = randomUUID()
    await pool.query(`INSERT INTO personal_offers(id,code,created_by,expires_at,plan,amount,unit,duration,status,
      workspace_id,claimed_email,approved_by,starts_at,ends_at)
      VALUES($1,$2,'owner',now()+interval '1 week','solo',$3,'days',5,'active',$4,$5,'owner',now(),now()+interval '5 days')`,
      [id, randomUUID(), amount, workspaceId, owner + "@example.org"])
    await pool.query("INSERT INTO offer_events(offer_id,event) VALUES($1,$2)", [id, amount ? "paid" : "granted"])
    return id
  }
  const paid = await create("owner", 115)
  await create("gift", 0)
  assert.equal((await readLastDay(pool)).payments, 1)
  const people = await listPeople(pool, month)
  assert.deepEqual(people.map(p => p.source).sort(), ["bog", "grant", "test"])
  assert.equal((await readPerson(pool, "owner", month))?.person.period, null)
  assert.equal((await readMonthCosts(pool, month, month)).people.get("gift")?.period, null)
  const money = await readMoney(pool)
  assert.deepEqual(money.testOrders.map(o => o.id), ["test"])
  assert.deepEqual(money.recent.map(o => o.source).sort(), ["bog", "grant"])
  assert.equal(money.current.find(o => o.source === "bog")?.amountGel, 1.15)
  const markup = renderToStaticMarkup(createElement(MoneyView, { ...money, testing: true }))
  const summary = JSDOM.fragment(markup).querySelector(".adm-figures")!.textContent
  assert.match(summary, /1[.,]15/)
  assert.doesNotMatch(summary, /249/)
  assert.ok((await readLog(pool)).some(e => e.text.includes("საქართველოს ბანკმა")))
  await pool.query("UPDATE personal_offers SET status='refund_pending',refund_requested_at=now()-interval '3 hours' WHERE id=$1", [paid])
  assert.ok((await readToday(pool, month)).some(item => item.key === "offer-" + paid && item.kind === "refund"))
  await pool.query("UPDATE personal_offers SET status='refunded',refunded_at=now() WHERE id=$1", [paid])
  assert.ok(!(await readMoney(pool)).current.some(o => o.source === "bog"))
})
