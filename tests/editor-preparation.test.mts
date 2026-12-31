import test from "node:test"
import assert from "node:assert/strict"
import { editorPreparation } from "../src/lib/brand/editor-preparation"
import { checkConcept } from "../src/application/weekly-planning/team-check"
import { preparationView, recordPreparation } from "../src/application/weekly-planning/preparation"
import type { PlanningRun, PreparationItem } from "../src/blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { DIRECTED_REVIEW_LIMITS, DIRECTED_WRITER_PROMPT, DIRECTED_SCHEDULE_PROMPT, POST_WRITER_PROMPT, POSTS_REVIEW_PROMPT } from "../src/blueprints/social/weekly-planning/prompts/posts"
import { CHANNEL_DECISION, EDITOR_BRIEF } from "../src/blueprints/social/weekly-planning/editorial"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas/review"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"

const run = { id: "week", ownerId:"owner", brandId: "brand", version: 1, week: "2027-04-05" } as PlanningRun
function prepared(): PostsBatch {
  const outline = scheduleFixture()
  outline.posts.length = 2
  for (const [i, post] of outline.posts.entries()) {
    post.title = "ერთი საერთო სათაური"
    post.visual.source = "client_original"
    post.visual.description = "SECRET. საერთო ხედი, მოდელის ფირფიტა და შეერთების ადგილი ახლოდან."
    post.channels = [post.channels[i]!]
    post.creativeDirectionKey = "c"+(i+1)
  }
  const shared = {sourceId:"facebook-3", share:"INTERNAL", producer:"both", purpose:"interest",
    directionKey:"d1", reaction:"აზრი", signal:"კითხვა", concept:"კადრი", format:"image", date:run.week, ideaKey:null} as const
  return { runId:run.id, status:"ready", step:"ready", approvedAt:null, leaseUntil:null, error:null, updatedAt:"2027-04-05T00:00:00Z",
    payload:{outline,copies:{p1:copyFixture(),p2:copyFixture()},repairs:0,review:null,editorial:{
      active:["facebook","instagram"],videoPaused:false,briefs:{creative:"PRIVATE",channels:{}},
      first:{},replies:{},selections:{c1:{...shared},c2:{...shared}}}} }
}

test("shared original asks once without sharing evidence between posts or leaking internal details", () => {
  const batch = prepared()
  const originals = preparationView(run,batch.payload,[]).filter(t=>t.id.endsWith("-original"))
  assert.equal(originals.length,2)
  const mixed: PreparationItem[] = [...originals,
    {...originals[0]!,owner:"specialist",action:"SECRET"},
    {...originals[0]!,owner:"editor",action:"PRIVATE"},
    {...originals[0]!,owner:"brand",invalid:true},
    {...originals[1]!,owner:"production",id:"p2-1",action:"INTERNAL"},
    {...originals[1]!,owner:"brand",answer:"ALREADY ANSWERED"}]
  const { requests, internalCount } = editorPreparation(mixed,batch,run)
  assert.equal(internalCount,4)
  assert.equal(requests.length,1)
  assert.deepEqual(requests[0]?.postKeys,["p1","p2"])
  assert.match(requests[0]!.text,/Facebook \/ Instagram/)
  assert.equal(requests[0]!.text.match(/ერთი საერთო სათაური/g)?.length,1)
  assert.match(requests[0]!.text,/საერთო ხედი.*ფირფიტა.*შეერთების ადგილი.*უფლება/)
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE|SECRET|INTERNAL|ALREADY|facebook-3|პიქსელ/)
  for (const original of originals) {
    assert.equal(original.answer,null)
    assert.equal(recordPreparation(run,batch.payload,[],original.revision,"ჩატში ვისაუბრეთ."),null)
  }
  batch.payload.editorial!.selections!.c2!.share = null
  assert.equal(editorPreparation(originals,batch,run).requests.length,2)
  assert.deepEqual(editorPreparation(originals,batch,{...run,id:"other"}),{requests:[],internalCount:2})
})

test("brand tasks without a matching reviewed idea stay internal and answered tasks stay closed", () => {
  const batch = prepared()
  const t = preparationView(run,batch.payload,[]).find(t=>t.id.endsWith("-original"))!
  const task: PreparationItem = {...t,id:"p1-1",owner:"brand",action:"INTERNAL",needsMedia:false}
  const result = editorPreparation([task,{...task,id:"p1-2"},{...task,id:"p2-1",postKeys:["p2"]},
    {...task,id:"p3-1",postKeys:["p3"]},{...task,answer:"done"}],batch,run)
  assert.equal(result.internalCount,4)
  assert.deepEqual(result.requests,[])
  assert.doesNotMatch(JSON.stringify(result),/INTERNAL/)
  assert.deepEqual(editorPreparation([],null,run),{requests:[],internalCount:0})
})

test("decision guidance can shape an idea but technical claims still need post-specific proof", () => {
  for (const prompt of [EDITOR_BRIEF, CHANNEL_DECISION, POST_WRITER_PROMPT, DIRECTED_WRITER_PROMPT])
    assert.match(prompt,/brandKnowledge\.decisionGuides/)
  for (const prompt of [POST_WRITER_PROMPT, DIRECTED_WRITER_PROMPT]) {
    assert.match(prompt,/ask_unda_assistant if available/)
    assert.match(prompt,/exact SKUs or one product name or category/)
    assert.match(prompt,/Without matching publicFacts or eligibleProof/)
    assert.match(prompt,/ask a concrete question that assumes no answer/)
    assert.match(prompt,/Leave technical detail out of unrelated posts/)
  }
  for (const prompt of [POSTS_REVIEW_PROMPT, DIRECTED_REVIEW_LIMITS]) {
    assert.match(prompt,/exact variant, units, arithmetic, conditions and evidence date/)
    assert.match(prompt,/assistant lookup cannot authorize a public claim/)
  }
})

test("review avoids routine geometry and unrelated advice, while real product claims still need proof", async () => {
  assert.match(DIRECTED_WRITER_PROMPT,/Do not import another post's lesson/)
  assert.match(DIRECTED_REVIEW_LIMITS,/its own commission/)
  assert.match(DIRECTED_SCHEDULE_PROMPT,/distinctive objects/)
  const result=await checkConcept(async <T,>(call: BrandModelCall) => {
    assert.match(call.prompt,/common-sense spatial relationships/)
    assert.match(call.prompt,/channel author owns the creative decision/)
    assert.doesNotMatch(call.prompt,/creative director owns the concept/i)
    assert.match(call.prompt,/safety instruction/)
    const reply={checks:IDEA_CHECKS,claims:[{kind:"explicit",text:"ყველა მოდელს ერგება.",type:"technical",evidenceRef:null}],findings:[]}
    assert.deepEqual(call.validate?.(reply),[])
    return reply as T
  }, {brandId:run.brandId,week:run.week,objective:null,directions:[]},
  {version:1,id:"work",input:{business:"example",audiences:[],platforms:["facebook"]},slots:[],records:{}},
  "c1","ყველა მოდელს ერგება.",{channel:"facebook",directionKey:"d1",purpose:"interest",reaction:"ინტერესი",signal:"კითხვები"},null)
  assert.equal(result.verdict.state,"conditional")
  assert.deepEqual(result.verdict.findings.map(f=>f.reason),["unverified_claim"])
})
