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
  assert.ok(PGHOST?.startsWith("/"))
  assert.equal(PGPORT, "55479")
  assert.equal(PGUSER, "unda")
  const pool = new Pool({ database: PGDATABASE, host: PGHOST, port: Number(PGPORT), user: PGUSER })
  t.after(() => pool.end())
  const check = await pool.query(`SELECT current_database()='unda_manager_test' AND current_user='unda'
    AND inet_server_addr() IS NULL AS local_test, to_regclass('public.unda_team_profile_events') AS events`)
  assert.equal(check.rows[0].local_test, true)
  if (!check.rows[0].events)
    await pool.query(await readFile(join(process.cwd(), "db/migrations/0062_unda_team_profiles.sql"), "utf8"))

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
})
