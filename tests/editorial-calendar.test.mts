import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { GE, occurrences } from "../src/blueprints/social/calendar"
import { containsDiscount, editorialWeek, parseMourningDeclarations, reviewCalendarPost, type MourningDeclaration } from "../src/blueprints/social/calendar/editorial"
import { currentMourningDeclarations } from "../src/blueprints/social/calendar/declarations.server"

const local: MourningDeclaration = {
  id: "test-1", title: "სატესტო ჩანაწერი", start: "2027-05-01", end: "2027-05-02",
  regions: ["IM"], source: "https://example.test/notice",
}
const note = ["სამუშაო საათები შეიცვალა."]
const announcement = ["ახალი ფილიალი", "გრაფიკული წარწერა", "− 25 %"]
const approvedGreeting = { id: "kutaisoba", intent: "congratulate", brandFit: true, audienceFit: true } as const

test("Georgian Orthodox memorial dates match published 2026 dates and change in 2027", () => {
  const dates = (year: number) => occurrences(GE, year + "-01-01", year + "-12-31")
    .filter(e => e.status === "calculated" && e.category === "faith" && e.tone === "remembrance")
    .map(e => e.start.slice(5))
  assert.deepEqual(dates(2026), ["02-14", "03-07", "03-14", "03-21", "04-21", "05-30", "11-07"])
  assert.deepEqual(dates(2027), ["03-06", "03-27", "04-03", "04-10", "05-11", "06-19", "11-06"])
  assert.equal(dates(2025).at(-1), "11-01")
  for (const d of dates(2027))
    assert.equal(reviewCalendarPost({date:"2027-"+d,content:announcement}).state, "clear")
})

test("Christmas and an Armenian memorial keep separate audiences and independent greeting decisions", () => {
  const date = "2027-01-07", id = "armenian-christmas-memorial"
  const christmas = { ...approvedGreeting, id: "orthodox-nativity" }
  const sale = { date, content: ["საშობაო ფასდაკლება −20%"] }
  for (const regions of [[], ["TB"], ["SJ"], Object.keys(GE.regions)]) {
    const wide = reviewCalendarPost({ ...sale, regions })
    assert.equal(wide.state, "clear")
    assert.equal(wide.sensitive, false)
    assert.equal(wide.noDiscounts, false)
    assert.ok(wide.events.some(e => e.id === christmas.id))
    assert.ok(wide.events.some(e => e.id === id && e.scope === "community" && e.commercialFit === "open"))
    assert.equal(reviewCalendarPost({ date, regions, content: note }).state, "clear")
  }
  const greeting = { date, content: ["გილოცავთ შობას! −20%"] }
  assert.equal(reviewCalendarPost(greeting).state, "review")
  assert.equal(reviewCalendarPost({ ...greeting, mentions: [christmas] }).state, "clear")
  const targeted = reviewCalendarPost({ ...sale, communityEventIds: [id] })
  assert.equal(targeted.state, "review")
  assert.equal(targeted.noDiscounts, false)
  assert.equal(targeted.events.find(e => e.id === id)?.commercialFit, "careful")
  assert.equal(targeted.events.find(e => e.id === christmas.id)?.commercialFit, "open")
  assert.equal(reviewCalendarPost({ ...sale, mentions: [{ ...christmas, id, intent: "mention" }] }).state, "review")
  const planning = editorialWeek("2027-01-04", [], [], [], [id])[3]!
  assert.deepEqual(planning.events, targeted.events)
  const declared = [{ ...local, regions: [], start: date, end: date }]
  assert.equal(reviewCalendarPost({ ...sale, declarations: declared, mentions: [christmas] }).state, "blocked")
  assert.equal(reviewCalendarPost({ ...sale, communityEventIds: [id], declarations: declared }).state, "blocked")
})

test("community relevance requires an explicit audience or a matching regional target", () => {
  for (const d of ["01-07", "02-23", "03-29", "05-03", "05-09", "07-05", "08-16", "09-13", "11-02"]) {
    const date = "2027-" + d
    const result = reviewCalendarPost({ date, content: announcement })
    assert.equal(result.state, "clear", d)
    const id = result.events.find(e => e.scope === "community")?.id
    assert.ok(id, d)
    assert.equal(reviewCalendarPost({ date, content: announcement, communityEventIds: [id] }).state, "review")
    assert.equal(reviewCalendarPost({ date, content: note, communityEventIds: ["other"] }).state, "clear")
  }
  const regional = { date: "2027-01-18", content: announcement }
  assert.equal(reviewCalendarPost(regional).state, "clear")
  assert.equal(reviewCalendarPost({ ...regional, regions: ["IM"] }).state, "clear")
  assert.equal(reviewCalendarPost({ ...regional, regions: ["IM", "SZ"] }).state, "review")
  assert.equal(reviewCalendarPost({ ...regional, regions: ["IM"], communityEventIds: ["lipanali"] }).state, "review")
  assert.throws(() => reviewCalendarPost({ ...regional, regions: ["NA"] }), /Unknown region/)
  assert.equal(reviewCalendarPost({ date: "2027-06-15", content: announcement, communityEventIds: ["ashura"] }).state, "clear")
})

test("international remembrance cannot close commercial content or trigger a date-only hold", () => {
  const date = "2027-08-19", communityEventIds = ["intl-humanitarian"]
  for (const content of [note, announcement, ["ჰუმანიტარული დახმარების მსოფლიო დღე"]]) {
    const result = reviewCalendarPost({ date, content, communityEventIds })
    assert.equal(result.state, "clear")
    assert.equal(result.noDiscounts, false)
    assert.ok(result.events.some(e => e.scope === "international" && e.commercialFit === "open"))
  }
})

test("throughout 2027, only protected public dates hold ordinary posts and block discounts", () => {
  const expected = ["02-25", "04-09", "08-07", "08-08", "09-27"].map(d => "2027-" + d)
  const sensitive: string[] = [], blocked: string[] = []
  for (let n = 0; n < 365; n++) {
    const date = new Date(Date.UTC(2027, 0, n + 1)).toISOString().slice(0, 10)
    const normal = reviewCalendarPost({ date, content: note })
    const sale = reviewCalendarPost({ date, content: announcement })
    if (normal.state === "review") sensitive.push(date)
    if (sale.state === "blocked") blocked.push(date)
    assert.equal(sale.noDiscounts, expected.includes(date), date)
    assert.equal(normal.sensitive, expected.includes(date), date)
    assert.equal(normal.state, expected.includes(date) ? "review" : "clear", date)
    assert.equal(sale.state, expected.includes(date) ? "blocked" : "clear", date)
  }
  assert.deepEqual(sensitive, expected)
  assert.deepEqual(blocked, expected)
  // Easter Monday coincides with 9 April in 2029.
  assert.equal(reviewCalendarPost({ date: "2029-04-09", content: announcement,
    communityEventIds: ["easter-monday"] }).state, "blocked")
})

test("a coincident international observance cannot exempt an unrelated promotion", () => {
  const date = "2027-09-27"
  const result = reviewCalendarPost({date,content:announcement,
    mentions:[{id:"intl-tourism",intent:"mention",brandFit:true,audienceFit:true}]})
  assert.ok(result.events.some(e=>e.id === "fall-of-sokhumi"))
  assert.ok(result.events.some(e=>e.id === "intl-tourism"))
  assert.equal(result.state, "blocked")
  assert.equal(reviewCalendarPost({date,content:note}).state,"review")
  assert.equal(reviewCalendarPost({date,content:note,hasDiscount:true}).state,"blocked")
  assert.equal(reviewCalendarPost({date,content:announcement,hasDiscount:false}).state,"blocked")
})

test("discount checks cover captions, split words, display labels and promotional numbers", () => {
  for (const line of ["ფასდაკლებით", "ფას და კლება", "ფას\u200bდაკლება", "ფასდაკლება".toUpperCase(),
    "სეზონური სეილი", "−20%", "– 10 პროცენტი", "20% OFF", "1 + 1 საჩუქრად", "ორი ერთის ფასად",
    "დაზოგეთ 15 ლარი", "ნახევარ ფასად", "პრომო-კოდი", "ფასები დავაკელით", "30%-იანი შეღავათი", "Скидка", "SALE"])
    assert.equal(containsDiscount([line]),true,line)
  for (const text of ["მაღაზია 17 საათზე დაიკეტება.", "ტენიანობაა 30%", "სიჩქარე 10%-ით გაიზარდა", "500 ლარი", "სამშვიდობო აქცია"])
    assert.equal(containsDiscount([text]),false,text)
})

test("mention, greeting and silence are independent of whether a date appears in the calendar", () => {
  const date = "2027-05-02", neutral = {date,regions:["IM"],content:note}
  const decision = reviewCalendarPost(neutral)
  assert.equal(decision.state,"clear")
  assert.ok(decision.events.every(e=>e.mentionPolicy === "silence"))
  assert.equal(reviewCalendarPost({...neutral,content:["გილოცავთ"]}).state,"review")
  assert.equal(reviewCalendarPost({...neutral,content:["დღეს ქუთაისობაა"]}).state,"review")
  const fit = reviewCalendarPost({...neutral,content:["გილოცავთ"],mentions:[approvedGreeting]})
  assert.equal(fit.events.find(e=>e.id === "kutaisoba")?.mentionPolicy,"congratulate")
  assert.equal(fit.state,"clear")
  const acknowledgement = reviewCalendarPost({...neutral, mentions:[{...approvedGreeting,intent:"mention"}]})
  assert.equal(acknowledgement.events.find(e=>e.id === "kutaisoba")?.mentionPolicy,"mention")
  for (const m of [{...approvedGreeting,brandFit:false},{...approvedGreeting,audienceFit:false},{...approvedGreeting,id:"unknown"}])
    assert.equal(reviewCalendarPost({...neutral,mentions:[m]}).state,"review")
  const memorial = reviewCalendarPost({date:"2027-05-03",content:["გილოცავთ"],mentions:[{ ...approvedGreeting,id:"easter-monday"}]})
  assert.equal(memorial.events.find(e=>e.id==="easter-monday")?.mentionPolicy,"mention")
  assert.equal(memorial.state,"review")
})

test("declarations include both endpoints, intersect local audiences and never recur automatically", () => {
  const check = (date:string,...regions:string[]) =>
    reviewCalendarPost({date,regions,content:announcement,declarations:[local]}).state
  assert.equal(check("2027-05-01","IM"),"blocked")
  assert.equal(check("2027-05-02","IM","GU"),"blocked")
  assert.equal(check("2027-05-02"),"blocked")
  assert.equal(check("2027-05-02","GU"),"clear")
  assert.equal(check("2028-05-02","IM"),"clear")
  assert.equal(check("2026-11-22","GU"),"blocked")
  assert.equal(check("2027-11-22","GU"),"clear")
  assert.equal(check("2026-03-22"),"blocked")
  assert.equal(check("2026-03-23"),"clear")
  const week = editorialWeek("2027-04-26",["IM"],[local])
  assert.equal(week.length,7)
  assert.equal(week.at(-1)?.events.find(e=>e.id==="test-1")?.category,"declared_mourning")
  assert.equal(week.at(-1)?.sensitive,true)
})

test("new notices apply at recheck and unreadable notice feeds fail closed", () => {
  const root = mkdtempSync(join(tmpdir(),"unda-schedule-"))
  const path = join(root,"days.json")
  const load = () => currentMourningDeclarations({ UNDA_MOURNING_FILE:path })
  const post = {date:"2027-05-02",content:announcement}
  try {
    assert.throws(load)
    writeFileSync(path,"[]")
    assert.equal(reviewCalendarPost({...post,declarations:load()}).state,"clear")
    writeFileSync(path,JSON.stringify([local]))
    assert.equal(reviewCalendarPost({...post,declarations:load()}).state,"blocked")
    assert.deepEqual(currentMourningDeclarations({ UNDA_MOURNING_DECLARATIONS:JSON.stringify([local]) }),[local])
    writeFileSync(path,"{")
    assert.throws(load)
    for (const invalid of [null, [local,local], [{...local,regions:["NA"]}], [{...local,end:"2027-04-31"}],
      [{...local,source:"unverified"}], [{...local,start:"2027-05-04"}], [{...local,id:"easter-sunday"}]])
      assert.throws(()=>parseMourningDeclarations(invalid))
  } finally {rmSync(root,{recursive:true,force:true})}
})
