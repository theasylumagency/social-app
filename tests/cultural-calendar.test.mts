import assert from "node:assert/strict"
import test from "node:test"
import { GE, culturalContext, localDay, occurrences, type CountryCalendar } from "../src/blueprints/social/calendar"
import { compilePlanningContext } from "../src/application/weekly-planning/advance"
import { compileCreativeInput } from "../src/blueprints/social/creative/context"
import { exploreCreativeDirections } from "../src/application/weekly-planning/creative"
import { createBrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { validateCreativeSelection } from "../src/blueprints/social/creative/model"
import { creativePostScheduleSchema } from "../src/blueprints/social/weekly-planning/posts"
import { planningFixture } from "./weekly-planning-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"

const year = (y: number) => occurrences(GE, y + "-01-01", y + "-12-31")

test("the Georgia edition has source-backed, distinct entries and regional coverage", () => {
  const ids = new Set(GE.entries.map(e => e.id))
  assert.equal(ids.size, GE.entries.length)
  assert.ok(ids.size >= 238)
  assert.deepEqual(new Set(GE.entries.flatMap(e => e.regions)), new Set(Object.keys(GE.regions)))
  for (const e of GE.entries) {
    assert.ok(e.id && e.context && e.title && e.sourceTitle)
    assert.equal(new URL(e.source).protocol, "https:")
    assert.equal(new Set(e.regions).size, e.regions.length)
    if (e.tone === "remembrance" || e.tone === "mourning") {
      assert.ok(e.remembranceScope, e.id)
      assert.equal(e.remembranceScope === "international", e.category === "global", e.id)
      if (e.category === "faith") assert.equal(e.remembranceScope, "community", e.id)
    } else assert.equal(e.remembranceScope, undefined, e.id)
  }
  assert.deepEqual(new Set(year(2027).map(e => e.id)), ids)
})

test("holiday rules resolve for each year and allow national coincidences", () => {
  for (const [i, date] of ["04-12", "05-02", "04-16", "04-08"].entries()) {
    const y = 2026 + i, days = year(y).filter(e => e.category === "public")
    assert.equal(days.length, 18)
    assert.equal(days.find(e => e.id === "easter-sunday")?.start, y + "-" + date)
  }
  assert.equal(year(2027).find(e => e.id === "black-friday")?.start, "2027-11-26")
  assert.equal(year(2029).filter(e => e.category === "public" && e.start === "2029-04-09").length, 2)
})

test("the same day can have distinct local meanings and one shared observance", () => {
  const exact = (...regions: string[]) => occurrences(GE, "2027-05-02", "2027-05-02", regions)
    .filter(e => e.start === e.end).map(e => e.id)
  assert.deepEqual(exact("IM"), ["easter-sunday", "kutaisoba"])
  assert.deepEqual(exact("GU"), ["easter-sunday", "shukhuti-lelo"])
  assert.deepEqual(exact("IM", "GU"), exact())
  assert.throws(() => exact("invalid"), /Unknown region/)
  assert.throws(() => occurrences(GE, "2027-02-29", "2027-03-01"), /Invalid/)
  assert.throws(() => occurrences(GE, "2027-03-01", "2027-02-28"), /Reversed/)
})

test("months do not become exact days, winter stays continuous and estimates expire", () => {
  const winter = culturalContext("2026-12-28")
  assert.equal(winter.from, "2026-12-21")
  assert.equal(winter.to, "2027-01-31")
  assert.ok(winter.events.some(e => e.timing === "season" && "months" in e && e.months?.[0]?.startsWith("2026") && e.months?.[1]?.startsWith("2027")))
  const events = culturalContext("2027-02-01").events
  assert.ok(events.some(e => e.timing === "needsConfirmation"))
  for (const e of events) {
    const approximate = ["season", "needsConfirmation"].includes(e.timing)
    assert.equal("months" in e, approximate)
    assert.equal("date" in e, !approximate)
    assert.equal("source" in e, false)
    assert.equal("remembranceScope" in e, false)
  }
  assert.equal(year(2027).find(e => e.id === "pesach")?.status, "annual")
  assert.equal(year(2031).find(e => e.id === "pesach")?.status, "check")
  assert.equal(year(2031).some(e => e.yearWindows), false)
})

test("each country supplies independent rules, local dates and areas", () => {
  const now = new Date("2026-12-31T20:01:00Z")
  assert.equal(localDay(now, GE), "2027-01-01")
  const other: CountryCalendar = {
    country: "XX", timeZone: "UTC", edition: "test", regions: { A: "Region A" },
    entries: [{ ...GE.entries[0]!, when: "moving", regions: ["A"] }],
    movable: (rule, y) => rule === "moving" ? y + "-01-10" : undefined,
  }
  assert.equal(localDay(now, other), "2026-12-31")
  const result = culturalContext("2027-01-04", other, ["A"])
  assert.equal(result.events.length, 1)
  assert.ok("date" in result.events[0]!)
  assert.equal(result.events[0]!.date, "2027-01-10")
  assert.equal(result.events[0]?.area, "Region A")
})

test("the request carries the weekly calendar and no editorial instructions or channel assignment", async () => {
  const run = await planningFixture()
  const planner = compilePlanningContext(run)
  run.payload.basis.payload.input.notes = "PRIVATE_TEST_SENTINEL"
  const input = compileCreativeInput(run.payload.basis, ["facebook"], { week: run.week })
  assert.deepEqual(input.calendar, planner.culturalCalendar)
  const reason = createBrandReasoner(async () => {}, {
    apiKey: "test-only", fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body))
      const context = JSON.parse(request.input)
      assert.deepEqual(Object.keys(context).sort(), ["audiences", "business", "calendar", "observations", "offers"])
      const expected = JSON.parse(JSON.stringify(planner.culturalCalendar, (key, value) => key === "tone" ? undefined : value))
      assert.deepEqual(context.calendar, expected)
      assert.doesNotMatch(request.input, /PRIVATE_TEST_SENTINEL/)
      assert.doesNotMatch(request.instructions, /example|platform|channel|voice|georgian|strategy|founder/i)
      assert.equal(request.text.verbosity, undefined)
      return Response.json({ output: [{ content: [{ type: "output_text", text: '{"ideas":[]}' }] }] })
    },
  })
  const exploration = await exploreCreativeDirections(input, reason)
  const schedule = scheduleFixture()
  schedule.posts.forEach(p => { p.creativeDirectionKey = null })
  const schema = creativePostScheduleSchema(exploration.directions, true)
  assert.deepEqual(validateSchema(schedule, schema), [])
  assert.deepEqual(validateCreativeSelection(schedule.posts, exploration), [])
  assert.ok(validateCreativeSelection(schedule.posts, { id: exploration.id, input, directions: [] }).length)
  schedule.posts[0]!.creativeDirectionKey = "missing"
  assert.ok(validateSchema(schedule, schema).length)
  assert.ok(validateCreativeSelection(schedule.posts, exploration).length)
})
