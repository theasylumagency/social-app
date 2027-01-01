import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import test from "node:test"
import { Pool } from "pg"
import { initialProfile } from "../src/application/team/directory"
import { teamStore } from "../src/infrastructure/postgres/team-profile"

const { NODE_ENV, PGDATABASE, PGHOST, PGPORT, PGUSER } = process.env
const disposable = NODE_ENV === "test" && PGDATABASE === "unda_manager_test"

test("team profiles isolate owners and members, serialize first edits and retain only applied changes",
  { skip: !disposable }, async t => {
  assert.ok(PGHOST?.startsWith("/") || PGHOST === "127.0.0.1")
  assert.equal(PGPORT, "55479")
  assert.equal(PGUSER, "unda")
  const pool = new Pool({ database: PGDATABASE, host: PGHOST, port: Number(PGPORT), user: PGUSER })
  t.after(() => pool.end())
  const check = await pool.query(`SELECT current_database()='unda_manager_test' AND current_user='unda'
    AND (inet_server_addr() IS NULL OR (inet_server_addr()='127.0.0.1' AND inet_client_addr()='127.0.0.1'))
    AS local_test, to_regclass('public.unda_team_profile_events') AS events`)
  assert.equal(check.rows[0].local_test, true)
  if (!check.rows[0].events) {
    await pool.query(await readFile(join(process.cwd(), "db/migrations/0062_unda_team_profiles.sql"), "utf8"))
    await pool.query(await readFile(join(process.cwd(), "db/migrations/0063_unda_team_assistant.sql"), "utf8"))
  }

  const owner = randomUUID()
  const store = teamStore(pool, owner)
  assert.throws(() => teamStore(pool, "test@example.invalid"))
  const start = initialProfile("editor")
  assert.deepEqual(await store.read("editor"), start)
  const first = { name: "ნინო", skills: "ტექსტის რედაქტირება" }
  const second = { name: "თეკლა", skills: "კვირის დაგეგმვა" }
  const run = randomUUID()
  await Promise.all([
    store.finish("editor", 0, run, "edited", first),
    store.finish("editor", 0, randomUUID(), "edited", second),
  ])
  const saved = await store.read("editor")
  const winner = saved.name === first.name ? first : second
  assert.deepEqual(saved, { ...winner, revision: 1 })
  assert.deepEqual(await store.read("creative"), initialProfile("creative"))
  assert.deepEqual(await store.list!(),new Map([["editor",saved]]))
  assert.equal((await teamStore(pool,randomUUID()).list!()).size,0)
  assert.deepEqual(await teamStore(pool, randomUUID()).read("editor"), start)

  await store.finish("editor", 1, run, "edited", { name: "", skills: "" }) // retry
  await store.finish("editor", 1, randomUUID(), "edited", winner)
  await store.finish("editor", 1, randomUUID(), "unchanged")
  await store.finish("editor", 1, randomUUID(), "rejected", first)
  await store.finish("editor", 1, randomUUID(), "edited", { name: "ა".repeat(61), skills: "" })
  assert.deepEqual(await teamStore(pool, owner).read("editor"), saved)
  await store.finish("editor", 1, randomUUID(), "edited", { name: "", skills: "" })
  assert.deepEqual(await store.read("editor"), { name: "", skills: "", revision: 2 })

  const { rows } = await pool.query(`SELECT decision, expected_revision, revision, previous_name,
    previous_skills, name, skills FROM public.unda_team_profile_events
    WHERE owner_user_id=$1 AND member_id='editor' ORDER BY revision, decision`, [owner])
  const edits = rows.filter(row => row.decision === "edited")
  assert.deepEqual(edits, [
    { decision: "edited", expected_revision: 0, revision: 1, previous_name: start.name, previous_skills: start.skills, ...winner },
    { decision: "edited", expected_revision: 1, revision: 2, previous_name: winner.name, previous_skills: winner.skills, name: "", skills: "" },
  ])
  const others = rows.filter(row => row.decision !== "edited")
  assert.deepEqual(others.map(row => row.decision), ["conflict", "rejected", "rejected", "unchanged", "unchanged"])
  for (const row of others) {
    assert.equal(row.revision, 1)
    assert.equal(row.expected_revision, row.decision === "conflict" ? 0 : 1)
    assert.deepEqual([row.previous_name, row.previous_skills, row.name, row.skills], [null, null, null, null])
  }

  await t.test("the shared assistant has a separate profile for each owner", async()=>{
    const assistant = teamStore(pool, randomUUID())
    await assistant.finish("assistant",0,randomUUID(),"edited",first)
    assert.deepEqual(await assistant.read("assistant"),{...first,revision:1})
    assert.deepEqual(await assistant.list!(),new Map([["assistant",{...first,revision:1}]]))
    assert.deepEqual(await assistant.read("materials"),initialProfile("materials"))
    assert.deepEqual(await store.read("assistant"),initialProfile("assistant"))
  })

  for (const [retired,successor] of [["business","materials"],["brand","strategy"]] as const) {
    await t.test(`retired ${retired} profiles stay in history without changing the ${successor} card`,async()=>{
      const legacyOwner=randomUUID()
      const cards=teamStore(pool,legacyOwner)
      const run=randomUUID()
      await pool.query(`INSERT INTO public.unda_team_profile_events
        (run_id, owner_user_id, member_id, expected_revision, revision, decision, previous_name, previous_skills, name, skills)
        VALUES ($1,$2,$5,0,1,'edited','','',$3,$4)`,[run,legacyOwner,first.name,first.skills,retired])
      const history=async()=> (await pool.query(`SELECT * FROM public.unda_team_profile_events
        WHERE owner_user_id=$1 AND member_id=$2`,[legacyOwner,retired])).rows
      const before=await history()
      assert.equal(before.length,1)
      assert.deepEqual(await cards.list!(),new Map())
      assert.deepEqual(await cards.read(successor),initialProfile(successor))
      await assert.rejects(cards.read(retired as never),/Unknown team member/)
      await assert.rejects(cards.finish(retired as never,1,randomUUID(),"edited",second),/Unknown team member/)
      await cards.finish(successor,0,randomUUID(),"edited",second)
      assert.deepEqual(await cards.list!(),new Map([[successor,{...second,revision:1}]]))
      assert.deepEqual(await history(),before)
    })
  }

  await t.test("legacy review history is read-only and cannot override an edited or cleared editor card",async()=>{
    const legacyOwner = randomUUID()
    const inherited = teamStore(pool, legacyOwner)
    for (const id of [owner, legacyOwner]) {
      await pool.query(`INSERT INTO public.unda_team_profile_events
        (run_id, owner_user_id, member_id, expected_revision, revision, decision, previous_name, previous_skills, name, skills)
        VALUES ($1,$2,'review',0,1,'edited','','',$3,$4),($5,$2,'review',1,2,'edited',$3,$4,$6,$7)`,
        [randomUUID(),id,first.name,first.skills,randomUUID(),second.name,second.skills])
    }
    assert.deepEqual(await store.list!(),new Map([["editor",{name:"",skills:"",revision:2}]]))
    assert.deepEqual(await store.read("editor"),{name:"",skills:"",revision:2})
    assert.deepEqual(await inherited.read("editor"),{...second,revision:0})
    assert.deepEqual(await inherited.list!(),new Map([["editor",{...second,revision:0}]]))
    assert.deepEqual(await inherited.read("creative"),initialProfile("creative"))
    assert.deepEqual(await teamStore(pool,randomUUID()).read("editor"),start)
    await assert.rejects(inherited.read("review" as never),/Unknown team member/)
    await assert.rejects(inherited.finish("review" as never, 2, randomUUID(), "edited", first),/Unknown team member/)
    const history = async()=> (await pool.query(`SELECT * FROM public.unda_team_profile_events
      WHERE owner_user_id=$1 ORDER BY member_id DESC, revision`,[legacyOwner])).rows
    const before = await history()
    assert.equal(before.length,2)
    await inherited.finish("editor",0,randomUUID(),"edited",second)
    await inherited.finish("editor",0,randomUUID(),"edited",first)
    await inherited.finish("editor",0,randomUUID(),"edited",second)
    const after = await history()
    assert.deepEqual(after.filter(row=>row.member_id==="review"),before)
    const changes = after.filter(row=>row.member_id==="editor")
    assert.deepEqual(changes.map(row=>row.decision).sort(),["conflict","edited","unchanged"])
    const edit=changes.find(row=>row.decision==="edited")
    assert.deepEqual([edit.previous_name, edit.previous_skills],[second.name,second.skills])
    assert.deepEqual(await inherited.read("editor"),{...first,revision:1})
    assert.deepEqual(await inherited.list!(),new Map([["editor",{...first,revision:1}]]))
  })
})
