import test from "node:test"
import assert from "node:assert/strict"
import { ownerArgument, readPilot, summarizePilot, type Snapshot } from "../scripts/editorial-pilot.mjs"
import type { Take } from "../src/blueprints/social/creative/team"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

const reason = "PRIVATE rationale"
const declined: Take = { concept: "", followUp: null, selection: { choice: "neither", selected: null, reason } }
const tie: Take = { concept: "PRIVATE concept", followUp: null, selection: { choice: "both", selected: "A", reason } }

function snapshot(): Snapshot {
  return {
    brand: "PRIVATE brand", week: "2026-12-28", version: 1, approved: false, step: "outline",
    payload: {
      ...emptyPosts(), team: {
        id: "PRIVATE team", version: 1,
        input: { business: "PRIVATE brand notes", platforms: ["facebook", "instagram"], audiences: [] },
        slots: [{ key: "c1", channel: "instagram" }, { key: "c2", channel: "facebook" }],
        pilot: { c1: { arm: "pair", first: "observer" }, c2: { arm: "synthesis" } },
        records: {},
      },
    },
  }
}

function ready(): Snapshot {
  const row = snapshot()
  const team = row.payload.team!
  team.complete = true
  team.records["director:c1"] = tie
  team.records["brief:c1"] = { c1: {
    directionKey: "d1", purpose: "attention", reaction: "PRIVATE reaction", signal: "PRIVATE signal", subject: "brand",
  } }
  row.step = "ready"
  row.approved = true
  row.payload.review = { summary: "PRIVATE review", issues: [] }
  row.payload.outline = scheduleFixture()
  row.payload.outline.posts = row.payload.outline.posts.slice(0, 2)
  row.payload.outline.posts.forEach((post, i) => { post.creativeDirectionKey = "c" + (i + 1) })
  row.payload.copies = { p1: copyFixture(), p2: copyFixture() }
  row.payload.repairDrafts = { p2: copyFixture() }
  return row
}

test("the export requires one explicit owner, excludes other weeks and keeps wholly unobserved allocations", () => {
  for (const args of [[], ["--owner"], ["--owner", " "], ["--owner", "--all"], ["--owner", "first", "second"]])
    assert.throws(() => ownerArgument(args))
  assert.equal(ownerArgument(["--owner", "one"]), "one")
  const row = snapshot()
  const legacy = snapshot()
  delete legacy.payload.team!.pilot
  assert.equal(summarizePilot([legacy, { ...row, week: "2027-01-18" }, { ...row, week: "2026-12-14" }]).assigned, 0)
  const report = summarizePilot([row, row])
  assert.equal(report.assigned, 2)
  assert.ok(report.units.every(u => u.state === "pending" && u.choice === null && u.clientPreference === null
    && u.batchApproval === "unknown" && u.observedSignal === null && u.postRepairRecorded === null))
  assert.equal(report.groups.find(g => g.channel === "instagram" && g.arm === "pair")!.firstChoices!.unknown, 1)
  assert.equal(report.groups.find(g => g.channel === "instagram" && g.arm === "synthesis")!.assigned, 0)
})

test("a single owner-scoped read binds the cohort and rolls back even if the read fails", async () => {
  for (const fail of [false, true]) {
    const statements: string[] = []
    const report = readPilot("private-owner", async (sql, params) => {
      statements.push(sql.split(" ")[0]!)
      if (sql.startsWith("BEGIN")) assert.equal(sql, "BEGIN READ ONLY")
      if (sql.startsWith("SELECT")) {
        assert.match(sql, /r\.owner_user_id = \$1/)
        assert.match(sql, /w\.owner_user_id = \$1/)
        assert.ok(sql.includes("i.source_weekly_run_id=r.id AND i.brand_id=r.brand_id"))
        assert.ok(sql.includes("a.channel=s.channel"))
        assert.ok(sql.includes("result.status='published' OR c.status='publicationFound'"))
        assert.ok(!sql.includes("private-owner"))
        assert.deepEqual(params, ["private-owner", "2026-12-21", "2027-01-11"])
        if (fail) throw Error("connection lost")
        return { rows: [snapshot()] }
      }
      return { rows: [] }
    })
    if (fail) await assert.rejects(report, /connection lost/)
    else assert.equal((await report).assigned, 2)
    assert.deepEqual(statements, ["BEGIN", "SELECT", "ROLLBACK"])
  }
})

test("deduplicate by brand, week, team and key, preserve repair evidence and omit identifiers and text", () => {
  const first = ready()
  const revision = structuredClone(first)
  revision.version = 2
  revision.approved = false
  revision.payload.outline!.posts.shift()
  revision.payload.copies = { p1: copyFixture() }
  revision.payload.team!.slots = []
  delete revision.payload.repairDrafts
  const report = summarizePilot([revision, first, first])
  assert.equal(report.assigned, 2)
  const [pair, synthesis] = report.units
  assert.equal(pair!.channel, "instagram")
  assert.equal(pair!.state, "omitted")
  assert.equal(pair!.everBatchApproved, true)
  assert.equal(pair!.batchApproval, "unknown")
  assert.equal(pair!.signalSpecified, true)
  assert.equal(synthesis!.channel, "facebook")
  assert.equal(synthesis!.state, "drafted")
  assert.equal(synthesis!.postRepairRecorded, true)
  assert.equal(synthesis!.clientPreference, null)
  assert.equal(synthesis!.batchApproval, "unknown")
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|ფოტო/)
  const other = ready()
  other.payload.team!.id = "other"
  assert.equal(summarizePilot([first, other, { ...first, week: "2027-01-11" }, { ...first, brand: "other" }]).assigned, 8)
})

test("a held pair is separate from a missing or approved draft, and retries do not erase the first choice", () => {
  const row = ready()
  row.payload.outline!.posts.shift()
  row.payload.copies = { p1: copyFixture() }
  row.payload.heldConcepts = [{ key: "c1", channel: "instagram", reason: "neither" }]
  row.payload.team!.records["director:c1"] = declined
  const held = summarizePilot([row])
  assert.equal(held.units[0]!.state, "held")
  assert.equal(held.units[0]!.batchApproval, "unknown")
  assert.equal(held.units[1]!.batchApproval, "approved")
  assert.equal(held.units[1]!.clientPreference, null)
  const retry = ready()
  retry.payload.team!.previousPairs = { c1: [{ observer: tie, associator: tie, director: declined }] }
  const after = summarizePilot([retry])
  assert.equal(after.units[0]!.everHeld, true)
  assert.equal(after.units[0]!.choice, "both")
  assert.equal(after.units[0]!.selected, "A")
  assert.equal(after.units[0]!.firstChoice, "neither")
  assert.equal(after.groups.find(g => g.channel === "instagram" && g.arm === "pair")!.firstChoices!.neither, 1)
})

test("publication requires an exact post and channel, survives prior revisions and never implies an audience result", () => {
  const first = ready()
  first.confirmed = [
    { postKey: "p1", channel: "facebook" },
    { postKey: "p2", channel: "instagram" },
    { postKey: "p3", channel: "facebook" },
  ]
  assert.ok(summarizePilot([first]).units.every(u => u.publication === "unknown" && !u.everPublished))
  first.confirmed.push({ postKey: "p2", channel: "facebook" }, { postKey: "p2", channel: "facebook" })
  const now = summarizePilot([first])
  assert.equal(now.units[1]!.publication, "published")
  assert.equal(now.units[1]!.format, "image")
  assert.equal(now.units[1]!.observedSignal, null)
  assert.equal(now.groups.find(g => g.channel === "facebook" && g.arm === "synthesis")!.published, 1)
  const revision = ready()
  revision.version = 2
  const report = summarizePilot([revision, first])
  assert.equal(report.units[1]!.publication, "unknown")
  assert.equal(report.units[1]!.everPublished, true)
  assert.equal(report.units[0]!.everPublished, false)
})

test("unassigned directed batches appear only in the observational baseline, once per unit", () => {
  const legacy = ready()
  const team = legacy.payload.team!
  delete team.pilot
  legacy.payload.creative = { mode: "directed", id: team.id, input: team.input,
    directions: team.slots.map(s => ({ key: s.key, platforms: [s.channel], coreThought: "PRIVATE draft" })) }
  legacy.confirmed = [{ postKey: "p2", channel: "facebook" }]
  const report = summarizePilot([legacy, legacy])
  assert.equal(report.assigned, 0)
  assert.equal(report.units.length, 0)
  assert.equal(report.baseline.observed, 2)
  assert.equal(report.baseline.groups.find(g => g.channel === "facebook")!.published, 1)
  assert.ok(report.baseline.groups.every(g => g.assigned === 0))
  assert.ok(report.baseline.units.every(u => u.choice === null && u.clientPreference === null))
  assert.equal(summarizePilot([legacy, ready()]).baseline.observed, 0)
  delete legacy.payload.team
  assert.equal(summarizePilot([legacy]).baseline.observed, 2)
})
