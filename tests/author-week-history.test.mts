import assert from "node:assert/strict"
import test from "node:test"
import type { Pool } from "pg"
import { scheduleFrames } from "../src/blueprints/social/weekly-planning/author-scenes"
import { readAuthorWeekHistory } from "../src/infrastructure/postgres/author-week-history"

const week = "2027-01-04"
const post = (dayOffset: number, format: string, ...channels: string[]) => ({
  dayOffset, format, channels: channels.map(channel => ({ channel, reason: "PRIVATE" })),
  title: "PRIVATE", brief: { job: "PRIVATE" }, consideration: { readerInterest: "PRIVATE" },
  visual: { description: "A door", frames: ["Closed", "Open"], preparation: "PRIVATE" },
})
const copy = (channel: string, caption: string) => ({ channel, caption, frames: [], script: "", onScreenText: [] })
const slides = [{ heading: "First", body: "Knock" }, { heading: "Then", body: "Enter" }]
const scenes = ["Outside", "A step", "A shadow", "A key", "A pause", "A knock", "Inside"]
const segments = [
  { seconds: 3, action: "Knock", speech: "", soundCue: "Three taps" },
  { seconds: 5, action: "Open", speech: "Hello", soundCue: "" },
]
function example() {
  return {
    approved: true, finished: false, moves: [],
    payload: {
      outline: { posts: [
        { ...post(6, "reel", "instagram"), creativeDirectionKey: "c9", directionKey: "d1",
          visual: { description: "A door", frames: scheduleFrames(scenes) } },
        post(0, "carousel", "facebook", "instagram"), post(3, "text", "linkedin"),
      ] },
      copies: {
        p1: { variants: [{ ...copy("instagram", ""), script: "Hello", onScreenText: ["One", "Two"] }] },
        p2: { variants: ["facebook","instagram"].map(c => ({ ...copy(c, c + " edit"),
          frames: slides.map(slide => ({ ...slide, note: "PRIVATE" })) })) },
        p3: { variants: [copy("linkedin", "Essay")] },
      },
      review: { issues: [{ postKey: "p3", severity: "advisory", message: "PRIVATE" }] },
      team: { input: "PRIVATE", slots: [{ key: "c9", channel: "instagram" }] }, repairDrafts: { p2: "PRIVATE" }, preparationEvidence: "PRIVATE",
      editorial: {
        selections: { c9: { format: "reel", directionKey: "d1", original: { title: "PRIVATE", needs: "PRIVATE", caption: "PRIVATE",
          slides: [{ heading: "", body: "PRIVATE" }], frames: scenes, sound: "A latch" } } },
        scripts: { p1: { script: "Hello", onScreenText: ["One", "Two"], treatment: "PRIVATE", segments } },
        authorWeek: { previous: ["PRIVATE"], reflections: "PRIVATE", sketches: "PRIVATE" },
      },
    },
    confirmed: [
      { postKey: "p2", channel: "instagram", date: "2026-12-29" },
      { postKey: "p1", channel: "instagram", date: "2027-01-04" },
      { postKey: "p3", channel: "facebook", date: "2026-12-31" },
    ],
  }
}
function read(...rows: unknown[]) {
  const pool = { query: async (sql: string, args: string[]) => {
    assert.deepEqual(args, ["owner", "brand", week])
    assert.match(sql, /^SELECT /)
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i)
    assert.match(sql, /w.owner_user_id=r.owner_user_id/)
    assert.match(sql, /r.owner_user_id=\$1 AND r.brand_id=\$2 AND r.week_start=\$3::date-7/)
    assert.match(sql, /p.status='ready' AND p.step='ready'/)
    assert.match(sql, /r.status IN \('approved','ready'\)/)
    assert.match(sql, /ORDER BY approved DESC,finished DESC,r.version DESC LIMIT 1/)
    assert.match(sql, /i.brand_id=r.brand_id AND i.source_weekly_run_id=r.id/)
    assert.match(sql, /result.status='published'.*c.status='publicationFound'/)
    assert.match(sql, /AT TIME ZONE 'Asia\/Tbilisi'/)
    return { rows }
  } } as unknown as Pool
  return readAuthorWeekHistory(pool, "owner", "brand", week)
}

test("one approved run, every channel and correct week across New Year, no unverified publication or private fields", async () => {
  const row = example()
  const posts = await read(row, example())
  assert.deepEqual(posts.map(p => [p.plannedDate, p.channel, p.caption, p.publication, p.publishedDate]), [
    ["2026-12-28", "facebook", "facebook edit", "unknown", null],
    ["2026-12-28", "instagram", "instagram edit", "published", "2026-12-29"],
    ["2026-12-31", "linkedin", "Essay", "unknown", null],
    ["2027-01-03", "instagram", "", "unknown", null],
  ])
  assert.ok(posts.every(p => p.copyStatus === "approved"))
  assert.deepEqual(posts[0]?.slides, slides)
  const film = posts[3]!
  assert.equal(film.script, "Hello")
  assert.deepEqual(film.onScreenText, ["One", "Two"])
  assert.deepEqual(film.segments, segments)
  assert.equal(film.sound, "A latch")
  assert.deepEqual(film.visualPlan, { description: "A door", frames: scenes })
  assert.doesNotMatch(JSON.stringify(posts), /PRIVATE|engagement|owner|brand/)
})

test("a completed studio order adjusts planned dates without establishing publication, stale cuts do not override edits", async () => {
  const row = example()
  row.payload.copies.p1.variants[0]!.script = "Revised"
  row.payload.outline.posts[0]!.visual.frames = ["Replacement scene"]
  const posts = await read({ ...row, approved: false, finished: true, confirmed: null, moves: [
    { postKey: "p1", to: "2026-12-29" }, { postKey: "p2", to: "2027-01-04" },
  ] })
  assert.deepEqual(posts.map(p => p.plannedDate), ["2026-12-29", "2026-12-31"])
  assert.equal(posts[0]?.script, "Revised")
  assert.deepEqual(posts[0]?.segments, [])
  assert.deepEqual(posts[0]?.visualPlan.frames, ["Replacement scene"])
  assert.equal(posts[0]?.sound, null)
  assert.ok(posts.every(p => p.copyStatus === "studio_final" && p.publication === "unknown"))
})

test("legacy drafts retain all current placements except blocked, mismatched, held and out-of-range posts", async () => {
  const row = example()
  const payload = { ...row.payload, editorial: undefined }
  payload.review.issues.push({ postKey: "p2", severity: "blocking", message: "PRIVATE" })
  const legacy = { payload, approved: false, confirmed: [] }
  const drafts = await read(legacy)
  assert.deepEqual(drafts.map(p => p.caption), ["Essay", ""])
  assert.ok(drafts.every(p => p.copyStatus === "reviewed_draft" && p.sound === null))
  payload.copies.p3.variants[0]!.channel = "facebook"
  assert.deepEqual(await read({ payload: { ...payload, heldConcepts: [{ key: "c9" }] } }), [])
  payload.outline.posts[0]!.dayOffset = 7
  assert.deepEqual(await read(legacy), [])
})

test("no usable week, unfinished review, week-wide hold or invalid date fails closed", async () => {
  const { payload } = example()
  assert.deepEqual(await read(), [])
  assert.deepEqual(await read({ payload: { ...payload, review: null } }), [])
  assert.deepEqual(await read({ payload: { ...payload, pendingFactReview: true } }), [])
  payload.review.issues.push({ postKey: "week", severity: "blocking", message: "PRIVATE" })
  assert.deepEqual(await read({ payload }), [])
  await assert.rejects(readAuthorWeekHistory({} as Pool, "owner", "brand", "2027-01-05"), /Invalid planning week/)
})
