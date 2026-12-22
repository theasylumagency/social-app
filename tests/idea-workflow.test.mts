import assert from "node:assert/strict"
import test from "node:test"
import { advanceIdeaQueue, startIdeaQueue, planningExploration, usableExploration, calendarIssues } from "../src/application/weekly-planning/idea-bank"
import { createPostSchedule, reviewPosts, writePost } from "../src/application/weekly-planning/posts"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { preparationTasks, validatePreparation } from "../src/blueprints/social/ideas/preparation"
import { buildIdeaBank, IDEA_CHECKS, type IdeaReview } from "../src/blueprints/social/ideas"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandReasoner, BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { creativeFixture, creativeReviewFixture } from "./creative-fixture"
import { scheduleFixture, copyFixture, editorialFixture } from "./weekly-posts-fixture"

const at="2026-12-21T11:00:00+04:00"
const ctx={brandId:"b1",week:"2026-12-21",at,strategy:{}}
function assessment(key:string) {
  return {key,strategy:{priority:"use",purpose:"მოთხოვნის გარკვევა",rationale:"მკაფიო მიზანი"},
    components:{insight:null,product:null,moment:null,audience:null,frame:null,claims:[],cta:null,measurement:"შეკითხვები ამ კვირაში"},
    measurementScope:"campaign",insightBasis:null,checks:IDEA_CHECKS,findings:[],signals:[],revisitOn:null}
}
test("hold the original and re-review a changed version before planner selection",async()=>{
  const creative=creativeFixture()
  creative.mode="open"
  creative.directions=creative.directions.slice(0,1)
  const original=structuredClone(creative.directions[0])
  const queue=startIdeaQueue(creative,ctx)
  const calls:string[]=[]
  const reason:BrandReasoner=async<T,>(call:BrandModelCall)=>{
    calls.push(call.step)
    const response=call.step==="idea_adaptation"?{versions:[{key:"c1",idea:"სხვა ვერსია"}]}:
      calls.length===1?{reviews:[{...assessment("c1"),findings:[{component:"moment",reason:"timing",note:"დრო აღარ გვრჩება",fix:"შევცვალოთ თარიღი"}]}]}:
      {reviews:[assessment("vc1")]}
    assert.deepEqual(call.validate?.(response),[])
    return response as T
  }
  assert.equal(await advanceIdeaQueue(queue,creative,ctx,reason),false)
  assert.equal(await advanceIdeaQueue(queue,creative,ctx,reason),false)
  assert.equal(await advanceIdeaQueue(queue,creative,ctx,reason),true)
  assert.deepEqual(calls,["idea_review","idea_adaptation","idea_review"])
  assert.deepEqual(creative.directions[0],original)
  assert.equal(queue.reviewed[1]!.parentId,queue.reviewed[0]!.id)
  const selection=usableExploration({...emptyPosts(),creative,ideaBank:queue.reviewed},at)
  assert.deepEqual(selection?.directions.map(r=>r.key),["vc1"])
  const plan = planningExploration({ ...emptyPosts(), creative, ideaBank: queue.reviewed }, at, ctx.brandId)
  assert.deepEqual(plan.available?.directions.map(r => r.key), ["c1", "vc1"])
  const posts = scheduleFixture().posts.slice(0,2)
  posts[0]!.creativeDirectionKey = "c1"
  posts[0]!.preparationFallback = "გადავდოთ გადაღება."
  posts[1]!.creativeDirectionKey = "vc1"
  assert.ok(validatePreparation(posts, plan.candidates, queue.reviewed).some(e => e.includes("one version")))
  posts[1]!.creativeDirectionKey = "c1"
  posts[1]!.preparationFallback = posts[0]!.preparationFallback
  assert.deepEqual(validatePreparation(posts, plan.candidates, queue.reviewed), [])
  const future={...ctx,week:"2026-12-28",at:"2026-12-28T10:00:00+04:00"}
  const fresh=creativeFixture()
  fresh.directions=[]
  assert.equal(startIdeaQueue(fresh,future,queue.reviewed).pending.length,1)
  assert.equal(startIdeaQueue(fresh,future,queue.reviewed,[queue.reviewed[1]!.id]).pending.length,0)
  assert.equal(startIdeaQueue(fresh,{...future,brandId:"b2"},queue.reviewed).pending.length,0)
})
test("original idea count is unrestricted, review checkpoints resume until all are covered",async()=>{
  const creative=creativeFixture()
  creative.directions=Array.from({length:17},(_,i)=>({key:"c"+(i+1),platforms:[],coreThought:"ფრაგმენტი "+i}))
  const queue=startIdeaQueue(creative,ctx)
  const sizes:number[]=[]
  const reason:BrandReasoner=async<T,>(call:BrandModelCall)=>{
    const {directions}=call.input as {directions:{key:string}[]}
    sizes.push(directions.length)
    return {reviews:directions.map(d=>assessment(d.key))} as T
  }
  for (let i=0;i<3;i++) assert.equal(await advanceIdeaQueue(queue,creative,ctx,reason),i===2)
  assert.deepEqual(sizes,[6,6,5])
  assert.equal(queue.reviewed.length,17)
})
test("calendar review examines actual proposed day, including unrelated visual promotions",()=>{
  const outline=scheduleFixture()
  const post=outline.posts[0]!
  outline.posts=[post]
  post.dayOffset=0
  const copy=copyFixture()
  const payload={...emptyPosts(),outline,copies:{p1:copy}}
  post.visual.description="ფასდაკლება 15%"
  assert.ok(calendarIssues("2027-09-27",payload).some(i=>i.severity==="blocking"))
  post.visual.description="საქმიანი გარემო"
  assert.ok(calendarIssues("2027-09-27",payload).some(i=>i.severity==="advisory"))
  assert.equal(calendarIssues("2027-09-27",payload).some(i=>i.severity==="blocking"),false)
})
test("a hard hold cannot be erased by rechecking the unchanged text, duplicate histories collapse",async()=>{
  const creative=creativeFixture()
  creative.mode="open"
  creative.directions=creative.directions.slice(0,1)
  assert.equal(usableExploration({...emptyPosts(),creative},at)?.directions.length,0)
  const queue=startIdeaQueue(creative,ctx)
  const reason:BrandReasoner=async<T,>(call:BrandModelCall)=>{
    assert.equal(call.step,"idea_review")
    return {reviews:[{...assessment("c1"),revisitOn:"2026-12-27",measurementScope:"idea",
      components:{...assessment("c1").components,measurement:null},
      findings:[{component:"claims",reason:"false_claim",note:"დაუდასტურებელი ცვლილება",fix:null}]}]} as T
  }
  assert.equal(await advanceIdeaQueue(queue,creative,ctx,reason),false)
  const held=queue.reviewed[0]!
  assert.equal(held.verdict.state,"blocked")
  assert.equal(held.measurementScope,null)
  const fresh=creativeFixture()
  fresh.directions=[]
  const next={...ctx,week:"2026-12-28",at:"2026-12-28T10:00:00+04:00"}
  const newQueue=startIdeaQueue(fresh,next,[held,held])
  assert.equal(newQueue.pending.length,0)
  assert.equal(newQueue.transform?.length,1)
  assert.equal(await advanceIdeaQueue(newQueue,fresh,next,async<T,>(call:BrandModelCall)=>{
    assert.equal(call.step,"idea_adaptation")
    return {versions:[{key:"r1",idea:held.raw}]} as T
  }),true)
  assert.deepEqual(newQueue.reviewed,[])
  assert.deepEqual(fresh.directions,[])
})

function provisional(brandId: string) {
  const creative = creativeFixture()
  creative.mode = "open"
  const proposal: IdeaReview = {
    ...assessment("c1"), strategy: { ...assessment("c1").strategy, priority: "use" },
    checks: [...IDEA_CHECKS], measurementScope: "idea",
    components: { ...assessment("c1").components, product: "ჩანთა", claims: [
      { kind: "implicit", type: "technical", evidenceRef: null, text: "სახელურის მოხსნა შესაძლებელია." },
    ] },
    findings: [{ component: "frame", reason: "production_check", note: "გადაღებამდე საჭიროა თანხმობა.", fix: "მიიღეთ წერილობითი თანხმობა." }],
  }
  const ideaBank = buildIdeaBank({ brandId, at: "2025-01-01T00:00:00Z", explorationId: creative.id,
    directions: creative.directions.slice(0, 2), reviews: [proposal, { ...proposal, key: "c2", checks: [] }] })
  return { ...emptyPosts(), creative, ideaBank }
}

test("only actual selections create tasks, sharing identical scoped claims but not individual production work", () => {
  const payload = { ...provisional(ctx.brandId), outline: scheduleFixture() }
  const tasks = () => preparationTasks(payload, ctx.week, ctx.brandId, at)
  assert.deepEqual(tasks(), [])
  for (const post of payload.outline.posts.slice(0, 2)) {
    post.creativeDirectionKey = "c1"
    post.preparationFallback = "გადაღება შემდეგ კვირას გადავიტანოთ."
    post.dayOffset = 2
  }
  const work = tasks()
  assert.equal(work.length, 3)
  assert.deepEqual(work.filter(t => t.owner === "production").map(t => t.postKeys), [["p1"], ["p2"]])
  const check = work.find(t => t.owner === "specialist")!
  assert.deepEqual(check.postKeys, ["p1", "p2"])
  assert.equal(check.deadline, "2026-12-22")
  assert.equal(check.fallback, payload.outline.posts[0]!.preparationFallback)
  assert.ok(check.action.includes("სახელურის მოხსნა"))
  assert.deepEqual(check.ideaIds, [payload.ideaBank[0]!.id])
  payload.outline.posts[1]!.dayOffset++
  assert.equal(tasks().length, 4)
  assert.ok(preparationTasks(payload, ctx.week, "other", at).every(t => t.invalid))
  payload.creative.directions[0]!.coreThought = "სხვა ვერსია"
  assert.equal(tasks().filter(t => t.invalid).length, 2)
  assert.ok(preparationTasks({ ...payload, ideaBank: [] }, ctx.week, ctx.brandId, at).every(t => t.invalid))
})

test("the schedule, writer and three independent reviews receive the same private open checks", async () => {
  const run = await completePlanningFixture(await planningFixture())
  run.payload.plannedOn = "2026-09-08"
  run.payload.cadence = { facebook: 1, instagram: 0 }
  const payload = provisional(run.brandId)
  const outline = scheduleFixture()
  const post = outline.posts[0]!
  outline.posts = [post]
  post.channels = [post.channels[0]!]
  post.creativeDirectionKey = "c1"
  const calls: string[] = []
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    calls.push(call.step)
    const input = call.input as { strategicReasons: { key: string; status: string; preparation: unknown[] }[]; preparation: { deadline: string }[] }
    let response: unknown
    if (call.step === "post_schedule") {
      assert.deepEqual(input.strategicReasons.map(r => r.key), ["c1"])
      assert.equal(input.strategicReasons[0]!.status, "conditional")
      assert.equal(input.strategicReasons[0]!.preparation.length, 2)
      assert.ok(call.validate!(outline).some(e => e.includes("preparationFallback")))
      post.preparationFallback = "გადაღების ნებართვის გარეშე პოსტს გადავდებთ."
      response = outline
    } else {
      assert.equal(input.preparation.length, 2)
      assert.ok(input.preparation.every(t => t.deadline === run.payload.plannedOn))
      assert.match(call.prompt, /private, outstanding/)
      if (call.step === "post_writer_p1") response = { variants: copyFixture().variants.slice(0, 1) }
      else if (call.step === "post_review") response = { summary: "შეფასება", issues: [] }
      else if (call.step === "post_editorial") response = editorialFixture(["p1"])
      else response = { posts: creativeReviewFixture(["p1"]).posts.slice(0, 1) }
    }
    assert.deepEqual(validateSchema(response, call.schema), [])
    assert.deepEqual(call.validate?.(response), [])
    return response as T
  }
  payload.outline = await createPostSchedule(run, reason, payload)
  payload.copies.p1 = await writePost(run, payload, "p1", reason)
  await reviewPosts(run, payload, reason)
  assert.deepEqual(calls.sort(), ["creative_critic", "post_editorial", "post_review", "post_schedule", "post_writer_p1"])
  payload.ideaBank[0]!.archivedAt = at
  await assert.rejects(writePost(run, payload, "p1", reason), /fresh review/)
})
