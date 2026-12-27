import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { editWorkspace, profiles } from "../src/lib/billing/workspace"
import {
  addPilotSlots, brandLimit, changeQuote, contractSelection, convertPilotAnnual, pilotAnnualQuote,
  renewPilots, sandboxStore, startPilot, type Membership
} from "../src/lib/billing/orders"

const database = { skip: !process.env.DATABASE_URL }

async function setup(t: TestContext, extra = 0, renew = true) {
  const blocked = async ():Promise<never> => { throw Error("No provider expected") }
  const network = t.mock.method(globalThis, "fetch", blocked)
  t.after(() => assert.equal(network.mock.callCount(), 0))
  for (const key of ["BILLING_MODE", "UNDA_VISUAL_PILOT_EMAILS"]) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.UNDA_VISUAL_PILOT_EMAILS = "mgr@example.test,other@example.test"
  const db = new Pool({connectionString:process.env.DATABASE_URL})
  const schema = "slots_" + randomUUID().replaceAll("-","")
  await db.query("CREATE SCHEMA " + schema)
  const pool = new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path=" + schema})
  t.after(async()=>{ await pool.end(); await db.query("DROP SCHEMA "+schema+" CASCADE"); await db.end() })
  const dir = new URL("../db/migrations/",import.meta.url)
  for (const file of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file,dir),"utf8"))
  }
  for (const id of ["mgr","other"]) {
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)',[id,id+"@example.test"])
  }
  const owner = await ensurePersonalWorkspace(pool,"mgr")
  assert.ok(await startPilot(pool,"mgr","studio","month",renew,extra))
  // Fixed 30-day bill with 15 whole or partial days remaining.
  await pool.query(`UPDATE sandbox_checkouts SET cycle_start=now()-interval '15 days 5 hours',
      cycle_end=now()+interval '14 days 19 hours'`)
  const store = sandboxStore(pool,{ checkout:blocked, status:blocked, recur:blocked, reverse:blocked })
  const current = async () => (await store.account("mgr")).current!
  const wallet = () => readVisualWallet(pool,owner)
  const edit = async (action:string,id="",name="") => {
    const data=new FormData()
    for (const [key,value] of Object.entries({action,id,name,notes:"history"})) data.set(key,value)
    return editWorkspace(pool,"mgr",data)
  }
  return {pool,store,current,wallet,edit}
}

function confirm(m:Membership,extra:number,plan="studio") {
  const choice={plan,period:m.access_period,extra}
  const quote=changeQuote(m,choice)
  assert.ok(quote)
  return {...choice,id:m.id,previous:m.manager_extra!,amount:quote.amount,start:m.cycle_start.toISOString(),
    end:m.cycle_end.toISOString(),renew:true}
}

test("Manager 3 → 4 → annual → 9 → Agency: one receipt per change, one monthly grant",database,async t=>{
  const {pool,current,wallet}=await setup(t)
  const first=await current(), before=await wallet()
  assert.equal(before.includedCredits,600)
  const q=confirm(first,1)
  assert.equal(q.amount,10000)
  assert.equal(await addPilotSlots(pool,"other",q),false)
  assert.equal(await addPilotSlots(pool,"mgr",{...q,amount:1}),false)
  assert.equal(await addPilotSlots(pool,"mgr",{...q,end:q.start}),false)
  const add=async (choice:ReturnType<typeof confirm>,credits:number)=>{
    const hits=await Promise.all(Array.from({length:3},()=>addPilotSlots(pool,"mgr",choice)))
    assert.equal(hits.filter(Boolean).length,1)
    const w=await wallet()
    assert.deepEqual(w.period?.start,before.period?.start)
    assert.equal(w.includedCredits,credits)
  }
  await add(q,800)
  const four=await current()
  assert.equal(four.amount,69900)
  assert.equal(brandLimit(four),4)
  assert.deepEqual(four.cycle_end,first.cycle_end)
  const annual=pilotAnnualQuote(four,Date.now())!
  assert.equal(annual.annual,899000)
  assert.equal(annual.credit,44950)
  assert.ok(await convertPilotAnnual(pool,"mgr",{id:four.id,plan:"studio",start:q.start,end:q.end,amount:annual.amount,renew:true}))
  assert.equal((await wallet()).includedCredits,800)
  const change=confirm(await current(),6)
  assert.equal(change.amount,1000000)
  await add(change,1800)
  const nine=await current()
  assert.equal(brandLimit(nine),9)
  assert.equal(changeQuote(nine,{plan:"studio",period:"year",extra:7}),null)
  const agency=confirm(nine,0,"agency")
  assert.equal(agency.amount,200000)
  await add(agency,1800)
  const ten=await current()
  assert.equal(ten.access_plan,"agency")
  assert.equal(brandLimit(ten),10)
  assert.equal(contractSelection(ten,ten.access_plan,ten.access_period)?.price,20990)
  // Both Manager with six extra slots and Agency grant 1800. Changing plan does not issue a second grant.
  assert.deepEqual((await wallet()).history.map(x=>x.delta).sort((a,b)=>a-b),[200,600,1000])
  const changes=await pool.query("SELECT old_limit,new_limit,amount FROM sandbox_manager_changes ORDER BY new_limit")
  assert.deepEqual(changes.rows.map(r=>[r.old_limit,r.new_limit,r.amount]),[[3,4,10000],[4,9,1000000],[9,10,200000]])
})

test("archive retains history and frees a seat; reduction takes effect on renewal and can be undone",database,async t=>{
  const {pool,store,current,wallet,edit}=await setup(t,1)
  const initial=await current()
  assert.equal(initial.amount,89900)
  const request={plan:"studio",period:"month",extra:0,previous:1,end:initial.cycle_end.toISOString()}
  const reduce=()=>store.manage("mgr",initial.id,"reduce",request)
  for (const name of ["A","B","C"]) assert.ok(await edit("save","",name))
  const fourth=await edit("save","","D")
  assert.ok(fourth)
  assert.equal(await edit("save","","E"),null)
  assert.equal(await reduce(),false)
  assert.equal(await edit("archive",fourth),fourth)
  const replacement=await edit("save","","E")
  assert.ok(replacement)
  assert.equal(await edit("restore",fourth),null)
  assert.equal(await edit("archive",replacement),replacement)
  assert.equal(await store.manage("other",initial.id,"reduce",request),false)
  assert.equal(await store.manage("mgr",initial.id,"reduce",{...request,previous:2}),false)
  assert.equal((await Promise.all([reduce(),reduce()])).filter(Boolean).length,1)
  const scheduled=await current()
  assert.equal(scheduled.manager_extra,1)
  assert.equal(scheduled.next_manager_extra,0)
  assert.equal((await wallet()).includedCredits,800)
  assert.equal(await edit("restore",fourth),null)
  assert.ok(await store.manage("mgr",initial.id,"undo"))
  assert.equal((await current()).next_manager_extra,null)
  assert.equal(await edit("restore",fourth),fourth)
  assert.equal(await edit("archive",fourth),fourth)
  assert.ok(await reduce())
  await pool.query(`UPDATE sandbox_checkouts SET cycle_start=now()-interval '30 days',
    cycle_end=now()-interval '1 hour' WHERE id=$1`,[initial.id])
  await renewPilots(pool)
  const renewed=await current()
  assert.equal(brandLimit(renewed),3)
  assert.equal(renewed.manager_extra,0)
  assert.equal(renewed.next_manager_extra,null)
  assert.equal((await wallet()).includedCredits,600)
  assert.equal(await edit("restore",fourth),null)
  const list=await profiles(pool,"mgr")
  assert.equal(list.filter(b=>!b.archived).length,3)
  assert.ok(list.find(b=>b.id===fourth && b.archived && b.notes==="history"))
  assert.equal((await pool.query("SELECT 1 FROM sandbox_manager_changes")).rowCount,0)
})

test("a reduction never opts a non-renewing Manager into another charge",database,async t=>{
  const {store,current}=await setup(t,1,false)
  const m=await current()
  assert.ok(await store.manage("mgr",m.id,"reduce",{plan:"studio",period:"month",previous:1,extra:0,end:m.cycle_end.toISOString()}))
  assert.equal((await current()).demo_renew,false)
  assert.ok(await store.manage("mgr",m.id,"undo"))
  assert.equal((await current()).demo_renew,false)
})
