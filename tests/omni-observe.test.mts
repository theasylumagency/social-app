import assert from "node:assert/strict"
import { test } from "node:test"
import { clip, fake } from "./omni-fixtures.mjs"
import { observeOmni, observerModel } from "../src/infrastructure/omni/observe.js"
import { omniMeter } from "../src/infrastructure/omni/meter.js"
import type { ReelDirection } from "../src/blueprints/social/reels/index.js"

const direction: ReelDirection = {
  anchor: "ხელი სახელურს ეხება", shots: [{seconds:10,action:"თითი სახელურს ეხება.",visual:"თითი იხრება",sound:"ქარი"}],
  voice: "კაცის დაბალი ხმა", speech: "ხედავ?", delivery: "ჩუმად", signature: "პაუზა", review: "სიტყვა სრულად ისმის?",
}
const note = "მეორე წამზე თითი სახელურს შეეხო. სიტყვას ვერ ვარჩევ."
const usage = { total_input_tokens:2400, total_output_tokens:200, total_thought_tokens:40, total_tokens:2640 }
function doc(text: string) {
  return {
    status: "completed", usage, steps: [
      {type:"user_input",content:[{type:"text",text:direction.anchor}]},
      {type:"thought",content:[{type:"text",text:"ნუ დააბრუნებ"}]},
      {type:"model_output",content:[{type:"text",text}]},
    ],
  }
}

test("separate video inspection sends the exact MP4 with a pinned plan and returns only the observed text", async t => {
  const calls = fake(t,() => ({body:doc(note)}))
  const video = clip()
  const result = await observeOmni(video, direction)
  assert.deepEqual(result, {observation:note,usage,costUsd:0.00132})
  assert.equal(calls.length,1)
  assert.equal(calls[0]!.options.family,4)
  const request = JSON.parse(calls[0]!.body!.toString("utf8"))
  assert.equal(request.model, observerModel)
  assert.equal(request.model, "gemini-3.5-flash-lite")
  assert.equal(request.store, false)
  assert.equal(request.stream, false)
  assert.equal(request.background, false)
  assert.equal(request.input[0].mime_type, "video/mp4")
  assert.equal(request.input[0].data,video.toString("base64"))
  assert.deepEqual(request.input[0].processing,{type:"static",fps:4})
  assert.deepEqual(JSON.parse(request.input[1].text.split("\n")[1]),direction)
  assert.match(request.system_instruction,/ვინაობას/)
  assert.match(request.system_instruction, /შეხება და გადაადგილება/)
  assert.equal(request.tools, undefined)
})

test("invalid directions or containers are rejected without provider calls", async t => {
  const calls = fake(t,() => ({body:doc(note)}))
  await assert.rejects(observeOmni(Buffer.alloc(2),direction),{code:"invalid_input"})
  await assert.rejects(observeOmni(clip(),{...direction,shots:[]}),{code:"invalid_input"})
  assert.equal(calls.length,0)
})

test("inspection reads one output representation and ignores echoed text", async t => {
  const replies = [
    {usage,output_text:note},
    {usage,outputs:[{type:"thought",text:"ფიქრი"},{type:"text",text:note}]},
    {...doc(note),output_text:"სხვა ტექსტი"},
  ]
  const requests = fake(t,() => ({body:replies.shift()}))
  for (let i=0; i<3; i++) assert.equal((await observeOmni(clip(),direction)).observation,note)
  assert.equal(requests.length,3)
})

test("a missing, oversized or blocked observation cannot become memory and does not retry", async t => {
  let status = 200, text = ""
  const calls = fake(t,() => ({status,body:doc(text)}))
  for (text of ["","English only","ა".repeat(1201)]) {
    await assert.rejects(observeOmni(clip(),direction),{code:"invalid_output",costUsd:0.00132})
  }
  status = 429
  await assert.rejects(observeOmni(clip(),direction),{code:"provider",httpStatus:429,costUsd:0.00132})
  assert.equal(calls.length,4)
})

test("observation cost includes cached input and thought tokens once", () => {
  const priced = {...usage,total_cached_tokens:1000,input_tokens_by_modality:[
    {modality:"video",tokens:1500},{modality:"audio",tokens:200},{modality:"text",tokens:700},
  ]}
  assert.equal(omniMeter(priced,"observe").costUsd,0.00105)
  for (const patch of [{total_cached_tokens:9999},{total_tokens:1000},{total_tool_use_tokens:1},
    {output_tokens_by_modality:[{modality:"video",tokens:200}]}]) {
    assert.equal(omniMeter({...priced,...patch},"observe").costUsd,null)
  }
})
