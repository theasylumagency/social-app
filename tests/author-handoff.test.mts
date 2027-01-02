import test from "node:test"
import assert from "node:assert/strict"
import { createPostSchedule, reviewPosts, writePost } from "../src/application/weekly-planning/posts"
import { authorCopy } from "../src/application/weekly-planning/author-handoff"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { AuthorOriginal, Placement } from "../src/blueprints/social/weekly-planning/editorial"
import { applyPostReview, postCopySchema, type PostFormat } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"

const avoidRewrite: BrandReasoner = async () => { throw Error("Unexpected rewrite") }
const checked = (reply: (call: BrandModelCall) => unknown): BrandReasoner => async <T,>(call: BrandModelCall) => {
  const raw = reply(call)
  assert.deepEqual(validateSchema(raw, call.schema), [])
  const value = call.ground ? call.ground(raw, []) : raw
  assert.deepEqual(call.validate?.(value), [])
  return value as T
}
const scene = "ფანჯრის შუქი"
const original: AuthorOriginal = {
  title: "ნაკერი", caption: "სად შეწყდა ძაფი?\n\nაქ.", frames: [scene, "კამერა უკან იხევს."],
  slides: [{heading:"ერთი",body:"ძაფი."},{heading:"",body:"კვანძი."}], needs: "ნებართვა", sound: null,
}

async function fixture(format: PostFormat, source: AuthorOriginal) {
  const run = await completePlanningFixture(await planningFixture())
  run.payload.cadence = { facebook: 1, instagram: 0 }
  const payload = preparationFixture(run.brandId, true)
  payload.outline = payload.review = null
  payload.copies = {}
  const job = {directionKey:"d1", purpose:"interest", reaction:"გაარჩიოს ნაკერი", signal:"მკითხველის კითხვა"} as const
  payload.creative!.mode = "directed"
  payload.creative!.directions[0]!.commission = {...job, channel:"facebook"}
  const placement: Placement = {...job, date:run.week, concept:"ნაკერის ამბავი", format, share:null, ideaKey:null,
    producer: format === "reel" ? "video" : "illustrator", original:structuredClone(source)}
  payload.editorial = {active:["facebook"], videoPaused:false, briefs:{creative:"",channels:{}}, first:{}, replies:{},
    selections:{c1:placement, c2:{...placement, original:{...source, caption:"OTHER_CHANNEL_PRIVATE"}}}}
  const schedule = scheduleFixture()
  schedule.posts.length = 1
  const post = schedule.posts[0]!
  post.channels.length = 1
  post.format = format
  post.creativeDirectionKey = "c1"
  post.preparationFallback = "პოსტი გადავდოთ."
  if (format !== "image") {
    post.visual.kind = format === "reel" ? "video" : "slides"
    post.visual.aspectRatio = "9:16"
  }
  const raw = {...schedule, posts:[{...post, consideration:{readerInterest:"ნაკერის პოვნა", purchaseStep:null, series:null, boost:null}}]}
  const plan = checked(call => {
    assert.equal(call.step,"post_schedule")
    assert.doesNotMatch(JSON.stringify(call.input), /OTHER_CHANNEL_PRIVATE/)
    assert.deepEqual((call.input as {decisions:{c1:{original:AuthorOriginal}}}).decisions.c1.original, source)
    return raw
  })
  return { run, payload, plan, raw, placement }
}

test("the scheduled placement keeps the original verbatim, reader copy stays separate, review and local repair remain active", async () => {
  const {run,payload,plan} = await fixture("carousel", original)
  payload.outline = await createPostSchedule(run, plan, payload)
  const post = payload.outline.posts[0]!
  assert.equal(post.title,original.title)
  assert.deepEqual(post.visual.frames, original.frames)
  const draft = payload.copies.p1 = await writePost(run,payload,"p1",avoidRewrite)
  assert.deepEqual(draft.variants,[{channel:"facebook",caption:original.caption,frames:original.slides,script:"",onScreenText:[]}])
  const issue = {kind:"fact", observedText:"აქ.", basis:"დეტალი დაუდასტურებელია.",repairInstruction:"ამოიღეთ პასუხი."}
  const review = await reviewPosts(run,payload,checked(call => {
    assert.equal(call.step,"post_review")
    assert.doesNotMatch(JSON.stringify(call.input), /OTHER_CHANNEL_PRIVATE/)
    const job = (call.input as {postContexts:{original:AuthorOriginal; publicFacts:string[]}[]}).postContexts[0]!
    assert.deepEqual(job.original,original)
    assert.deepEqual(job.publicFacts,[])
    return {summary:"გადასამოწმებელია.",posts:[{postKey:"p1",issues:[issue]}]}
  }))
  assert.equal(applyPostReview(payload,review),"writing")
  const repaired = await writePost(run,payload,"p1",checked(call => {
    const input = call.input as {original:AuthorOriginal;previousDraft:unknown}
    assert.deepEqual(input.original, original)
    assert.deepEqual(input.previousDraft, draft)
    assert.doesNotMatch(JSON.stringify(input), /OTHER_CHANNEL_PRIVATE/)
    return {variants:[{...draft.variants[0],caption:"სად შეწყდა ძაფი?"}]}
  }))
  assert.equal(repaired.variants[0]?.caption,"სად შეწყდა ძაფი?")
  draft.variants[0]!.frames[0]!.body = "შეცვლილი"
  assert.deepEqual(payload.editorial!.selections!.c1!.original,original)
})

test("full scenes still trigger client original checks when a detail disappears from the compact brief", async () => {
  const source = {...original, frames:["ა".repeat(300)+" actual product "+"ბ".repeat(300)], slides:[]}
  const {run,payload,raw} = await fixture("image",source)
  payload.outline = await createPostSchedule(run,checked(call=>{
    const projected = call.ground!(raw,[])
    assert.ok(call.validate!(projected).some(error => error.includes("client_original")))
    raw.posts[0]!.visual.source = "client_original"
    return raw
  }),payload)
  const post = payload.outline.posts[0]!
  assert.ok(post.visual.frames[0]!.length <= 400)
  assert.equal(post.visual.source,"client_original")
  assert.deepEqual((await writePost(run,payload,"p1",avoidRewrite)).variants[0]?.frames,[])
  post.visual.frames[0] = "edited"
  await assert.rejects(writePost(run,payload,"p1",avoidRewrite),/no longer matches/)
})

test("a reel retains all scenes and uses only the finished screenplay for speech and overlays", async () => {
  const source = {...original, frames:Array.from({length:8},(_,i)=>scene+" "+i),slides:[],sound:"ქარის ხმა"}
  const {run,payload,plan,placement} = await fixture("reel",source)
  payload.outline = await createPostSchedule(run,plan,payload)
  assert.equal(payload.outline.posts[0]!.visual.frames.length,6)
  assert.deepEqual(placement.original, source)
  await assert.rejects(writePost(run,payload,"p1",avoidRewrite),/screenplay/)
  payload.editorial!.scripts = {p1:{script:"",onScreenText:["ნაკერი"],treatment:"ჩუმად"}}
  const draft = await writePost(run,payload,"p1",avoidRewrite)
  assert.deepEqual(draft.variants,[{channel:"facebook",caption:original.caption,frames:[],script:"",onScreenText:["ნაკერი"]}])
  draft.variants[0]!.caption = "კლიენტის შესწორება."
  payload.copies.p1 = draft
  assert.deepEqual(await writePost(run,payload,"p1",avoidRewrite),draft)
})

test("story requires one authored slide and an empty caption, malformed copy cannot become a draft", async () => {
  const source = {...original, frames:[scene], slides:original.slides.slice(0,1), caption:""}
  const {run,payload,plan,placement} = await fixture("story",source)
  payload.outline = await createPostSchedule(run,plan,payload)
  const post = payload.outline.posts[0]!
  const copy = await writePost(run,payload,"p1",avoidRewrite)
  assert.deepEqual(validateSchema(copy,postCopySchema(post)),[])
  assert.deepEqual(copy.variants[0]!.frames,source.slides)
  assert.throws(()=>authorCopy(post,{...source,slides:[]}),/slide count/)
  placement.original!.caption = "არასწორი"
  await assert.rejects(writePost(run,payload,"p1",avoidRewrite),/Invalid author copy/)
})

test("wordless author slides stay empty without weakening legacy copy", async () => {
  const source = {...original, slides:original.frames.map(()=>({heading:"",body:""}))}
  const {run,payload,plan} = await fixture("carousel",source)
  payload.outline = await createPostSchedule(run,plan,payload)
  const copy = await writePost(run,payload,"p1",avoidRewrite)
  assert.deepEqual(copy.variants[0]!.frames,source.slides)
  assert.ok(validateSchema(copy,postCopySchema(payload.outline.posts[0]!)).length)
})

test("binding prose checks request a scoped correction before review", async () => {
  const source = {...original,caption:"დავალება p1."}
  const {run,payload,plan} = await fixture("carousel",source)
  payload.outline = await createPostSchedule(run,plan,payload)
  const result = await writePost(run,payload,"p1",checked(call=>{
    assert.match(call.step,/post_writer_p1/)
    const data = call.input as {original:AuthorOriginal; validationErrors:string[]}
    assert.deepEqual(data.original,source)
    assert.match(data.validationErrors.join(" "),/opaque reference/)
    assert.ok(call.validate!(authorCopy(payload.outline!.posts[0]!,source)).length)
    return authorCopy(payload.outline!.posts[0]!,original)
  }))
  assert.equal(result.variants[0]!.caption,original.caption)
})
