import test from "node:test"
import assert from "node:assert/strict"
import { CALENDAR_INSTRUCTIONS, planningDays } from "../src/application/weekly-planning/idea-bank"
import { PRODUCTION_GUIDANCE, productionBrief } from "../src/application/weekly-planning/production"
import { checkConcept } from "../src/application/weekly-planning/team-check"
import { reviewCalendarPost } from "../src/blueprints/social/calendar/editorial"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas/review"
import { DIRECTED_SCHEDULE_PROMPT } from "../src/blueprints/social/weekly-planning/prompts/posts"
import { canGenerateVideo } from "../src/blueprints/social/weekly-planning/production"
import { validatePostSchedule } from "../src/blueprints/social/weekly-planning/posts"
import { validateVisualSource } from "../src/blueprints/social/weekly-planning/visual-source"
import { scheduleFixture } from "./weekly-posts-fixture"

test("authors receive distinct opportunities on the same day without an editorial verdict", () => {
  const days = planningDays("2027-04-05")
  const events = days.find(d => d.date === "2027-04-07")!.events
  assert.ok(events.some(e => e.ifRelevant === "congratulate"))
  assert.ok(events.some(e => e.ifRelevant === "mention"))
  for (const e of days.flatMap(d => d.events)) {
    assert.equal("default" in e || "mentionPolicy" in e, false)
    assert.equal("customs" in e || "affinities" in e, false)
  }
  assert.doesNotMatch(CALENDAR_INSTRUCTIONS, /default to silence/i)
  const day = days.find(d => d.date === "2027-04-09")!
  assert.ok(day.sensitive && day.noDiscounts)
  assert.ok(day.events.some(e => e.scope === "public_mourning" && e.ifRelevant === "mention" && e.doNot.length))
  assert.equal(reviewCalendarPost({date:day.date, content:["ფასდაკლება"]}).state,"blocked")
})

test("an illustrative video can be planned without unlocking generation, uploads or publication", () => {
  const schedule = scheduleFixture()
  const post = schedule.posts[0]!
  post.format = "reel"
  post.visual = {source:"illustrative",kind:"video",aspectRatio:"9:16",description:"სცენა",frames:["სცენა"]}
  assert.deepEqual(validatePostSchedule(schedule, ["d1","d2","d3"]), [])
  assert.deepEqual(validateVisualSource(post), [])
  const production = {aiVideo:false, instagramVideoStory:false, availableCredits:45, renewalAt:null, renewalConfirmed:false}
  assert.equal(canGenerateVideo(post), false)
  assert.equal(canGenerateVideo(post,production), false)
  assert.equal(canGenerateVideo(post,{...production,aiVideo:true}), true)
  post.visual.source = "client_original"
  assert.equal(canGenerateVideo(post,{...production,aiVideo:true}), false)
  assert.deepEqual(productionBrief({...production,videoPaused:true}).production,
    {aiVideo:false,instagramVideoStory:false,notice:"ამ კვირაში ვიდეოს არ ვაკეთებთ."})
  assert.doesNotMatch(DIRECTED_SCHEDULE_PROMPT, /with no generation capability.*use client_original/i)
  assert.match(PRODUCTION_GUIDANCE,/one to three approved reference images before each Omni generation/i)
})

test("the concept check distinguishes a fictional scene from evidence and real rights", async () => {
  const row = await checkConcept(async <T,>(call: import("../src/infrastructure/models/brand-reasoning").BrandModelCall) => {
    assert.match(call.prompt,/A fictional, unidentifiable subject does not/)
    assert.match(call.prompt,/Synthetic media cannot prove a demonstration, testimonial or outcome/)
    assert.doesNotMatch(JSON.stringify(call.input), /"default":"silence"/)
    return {checks:IDEA_CHECKS,claims:[],findings:[]} as T
  }, {brandId:"brand",week:"2027-04-05",objective:null,directions:[]},
  {version:1,id:"work",input:{business:"example",audiences:[],platforms:["facebook"]},slots:[],records:{}},
  "c1","გამოგონილი სცენა",{channel:"facebook",directionKey:"d1",purpose:"connection",reaction:"ღიმილი",signal:"რეაქციები"},null)
  assert.deepEqual(row.verdict.findings,[])
})
