import assert from "node:assert/strict"
import { test } from "node:test"
import { fake, clip, key } from "./omni-fixtures.mjs"
import { summarizeCosts, type UsageRow } from "../src/application/admin-console/model.js"
import { usageCost } from "../src/application/admin-console/prices.js"
import sharp from "sharp"
import { OmniError, omniModel, omniVoices, renderOmni, testOmniAccess } from "../src/infrastructure/omni/index.js"
import { omniMeter } from "../src/infrastructure/omni/meter.js"

const prompt = "კამერა უახლოვდება ფანჯარას. გვესმის თბილი ხმა ქართულად."
const reference = async (background="blue")=>({mimeType:"image/webp",
  data:await sharp({create:{width:4,height:4,channels:3,background}}).webp().toBuffer()})
const usage = {
  total_input_tokens: 1101, total_output_tokens: 57920, total_thought_tokens: 100, total_tokens: 59121,
  input_tokens_by_modality: [{ modality: "image", tokens: 1000 }, { modality: "text", tokens: 101 }],
  output_tokens_by_modality: [{ modality: "video", tokens: 57920 }],
  total_cached_tokens: 0, total_tool_use_tokens: 0,
}

const part = (video = clip()) => ({ type: "video", mime_type: "video/mp4", data: video.toString("base64") })
const output = (...parts: unknown[]) => ({
  status: "completed",
  steps: [{ type: "user_input", content: [part()] }, { type: "model_output", content: parts }],
  usage,
})

test("access check uses a fixed IPv4 metadata GET, never a render", async t => {
  let name = "models/" + omniModel
  const requests = fake(t, () => ({ body: { name } }))
  assert.equal(await testOmniAccess(), true)
  name += "-other"
  assert.equal(await testOmniAccess(), false)
  assert.equal(requests.length, 2)
  for (const {options,body} of requests) {
    assert.equal(options.hostname, "generativelanguage.googleapis.com")
    assert.equal(options.family, 4)
    assert.equal(options.method, "GET")
    assert.equal(options.path, "/v1beta/models/gemini-omni-1.2-flash")
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(body, undefined)
  }
})

test("one non-stored native Interactions request, preserved Georgian and reference image", async t => {
  const requests = fake(t, () => ({body: output(part())}))
  const data = await sharp({ create: {width: 16, height: 16, channels: 3, background: "red"} }).webp().toBuffer()
  const r = await renderOmni({ prompt, photo: { mimeType: "image/webp", data } })
  assert.equal(requests.length, 1)
  const {options, body} = requests[0]!
  assert.equal(options.method, "POST")
  assert.equal(options.family, 4)
  assert.equal(options.path, "/v1beta/interactions")
  assert.equal((options.headers as Record<string,string>)["x-goog-api-key"], key)
  assert.deepEqual(JSON.parse(body!.toString()), {
    model: omniModel,
    input: [{ type: "image", mime_type: "image/webp", data: data.toString("base64") }, {type:"text",text:prompt}],
    response_format: {type:"video",aspect_ratio:"9:16",resolution:"720p",duration:"10s"},
    background:false, stream:false, store:false,
  })
  assert.deepEqual(r, {video:clip(), audio:true, width:720, height:1280, seconds:10, usage, costUsd:0.6975915})
})

test("one reference, no invented voice controls, usage missing stays unknown", async t => {
  const requests = fake(t, () => ({body: {...output(part(clip(720,10000,false))),usage:undefined}}))
  const ref=await reference()
  const r = await renderOmni({prompt,photos:[ref]})
  assert.equal(r.audio, false)
  assert.equal(r.costUsd, null)
  assert.deepEqual(omniVoices, [])
  const request = JSON.parse(requests[0]!.body!.toString())
  assert.deepEqual(request.input,[{type:"image",mime_type:ref.mimeType,data:ref.data.toString("base64")},{type:"text",text:prompt}])
  assert.equal(request.generation_config, undefined)
  assert.equal(request.response_format.voice, undefined)
})

test("invalid photo, unrecognized voice, blank prompt or bad key never reach the wire", async t => {
  const requests = fake(t, () => ({body:{}}))
  const data = await sharp({create:{width:3,height:3,channels:3,background:"blue"}}).jpeg().toBuffer()
  const ref=await reference()
  for (const bad of [
    {prompt}, {prompt,photos:[]}, {prompt,photos:[ref,ref,ref,ref]}, {prompt,photos:[ref,null]},
    {prompt,photo:ref,photos:[ref]}, {prompt,photos:[ref,{...ref,data:Buffer.alloc(0)}]},
    {prompt,photo:ref,voice:"Kore"}, {prompt:" ",photos:[ref]},
    {prompt,voice:"Kore"}, {prompt:"  "}, {prompt,photo:{mimeType:"image/png",data}},
    {prompt,photo:{mimeType:"image/jpeg",data:data.subarray(0, data.length-20)}},
  ]) await assert.rejects(renderOmni(bad as Parameters<typeof renderOmni>[0]), {code:"invalid_input"})
  process.env.GEMINI_API_KEY = key+"\r\nsecret"
  await assert.rejects(renderOmni({prompt,photos:[await reference()]}), {code:"configuration"})
  assert.equal(requests.length, 0)
})

test("two or three ordered references share one render, with no dropped parts",async t=>{
  const requests=fake(t,()=>({body:output(part())}))
  const refs=await Promise.all(["red","green","blue"].map(reference))
  for(const count of [2,3]){
    const photos=refs.slice(0,count)
    await renderOmni({prompt,photos})
    const data=JSON.parse(requests[count-2]!.body!.toString())
    assert.deepEqual(data.input,[...photos.map(p=>({type:"image",mime_type:p.mimeType,data:p.data.toString("base64")})),{type:"text",text:prompt}])
  }
  assert.equal(requests.length,2)
})

test("invalid media preserves the meter and never triggers a second paid request", async t => {
  const bad = [
    output(), output(part(),part()), output({...part(),mime_type:"video/webm"}), output({...part(),data:part().data+"!"}),
    output(part(clip().subarray(0,140))), output(part(clip(720,6000))), output(part(clip(1280))),
    output(part(Buffer.concat([clip(),Buffer.from([0,0,0,2,0,0,0,0])]))),
    {usage,outputs:[part(), part()]}, {usage,output_video:{data:"AAAA"}},
    {usage,output_video:{data:part().data,mime_type:null}},
    {...output(part(clip(1280))),output_video:part()},
  ]
  let i = 0
  const requests = fake(t, () => ({body:bad[i]}))
  for (; i<bad.length; i++) await assert.rejects(renderOmni({prompt,photos:[await reference()]}), {code:"invalid_output",costUsd:0.6975915})
  assert.equal(requests.length, bad.length)
})

test("cups pilot output aliases can omit MIME only for a verified MP4", async t => {
  const data = part().data
  const responses = [
    {usage,output_video:{data}},
    {usage,outputs:[{type:"thought",data:"abc"},{type:"video",data}]},
    {...output(part()),output_video:part(clip(1280))},
  ]
  const requests = fake(t, () => ({body:responses.shift()}))
  const jpeg = await sharp({create:{width:16,height:16,channels:3,background:"blue"}}).jpeg().toBuffer()
  for (let i=0; i<3; i++) {
    const result = await renderOmni({prompt, photo:{mimeType:"image/jpeg",data:jpeg}})
    assert.deepEqual(result.video,clip())
    assert.equal(result.costUsd,0.6975915)
    assert.equal(JSON.parse(requests[i]!.body!.toString()).input[0].data,jpeg.toString("base64"))
  }
  assert.equal(requests.length,3)
})

test("HTTP, provider and transport errors stay redacted and never retry or redirect", async t => {
  let status = 429
  const requests = fake(t, () => {
    if (!status) throw Error(key)
    return {status, body: {status:"failed", error: {message:key}, usage:{...usage,debug:key}}}
  })
  for (status of [429,302,503,200,0]) {
    await assert.rejects(renderOmni({prompt,photos:[await reference()]}), error => {
      assert.ok(error instanceof OmniError)
      assert.equal(error.code, status ? "provider" : "transport")
      assert.equal(error.httpStatus, status || null)
      assert.equal(error.costUsd, status ? 0.6975915 : null)
      assert.ok(!(String(error)+JSON.stringify(error)).includes(key))
      return true
    })
  }
  assert.equal(requests.length, 5)
})

test("meter rejects ambiguous usage and only infers exact 10s video token totals", () => {
  const byParts = omniMeter({input_tokens_by_modality:usage.input_tokens_by_modality,
    output_tokens_by_modality:usage.output_tokens_by_modality,total_thought_tokens:100})
  assert.equal(byParts.usage.total_input_tokens,1101)
  assert.equal(byParts.usage.total_output_tokens,57920)
  assert.equal(byParts.costUsd,0.6975915)
  const inferred = omniMeter({...usage,output_tokens_by_modality:undefined})
  assert.equal(inferred.usage.video_tokens_inferred, true)
  assert.equal(inferred.costUsd, 0.6975915)
  assert.equal(omniMeter({...usage,output_tokens_by_modality:[{modality:"VIDEO",tokens:57910},{modality:"text",tokens:10}]}).costUsd,0.6975615)
  for (const patch of [
    {total_cached_tokens:2}, {total_thought_tokens:-1}, {total_tokens:12}, {total_tool_use_tokens:4},
    {total_input_tokens:0}, {input_tokens_by_modality:null}, {output_tokens_by_modality:[{modality:"audio",tokens:57920}]},
    {output_tokens_by_modality:[{modality:"video",tokens:28960},{modality:"video",tokens:28960}]},
  ]) assert.equal(omniMeter({...usage,...patch}).costUsd,null)
})

test("video prices remain distinct from OpenAI and missing meters stay visible", () => {
  const row: UsageRow = {
    ownerId: "owner", brandId: "brand", stage: "videos", outcome: "ok", freeStudy: false,
    metered: true, calls: 1, model: omniModel, day: "2026-12-26", long: false,
    input: 1101, cached: 0, cacheWrite: 0, output: 57920, seconds: 0, invoiceUsd: 0.6975915,
  }
  assert.equal(usageCost(row), 0.6975915)
  assert.equal(usageCost({...row, model:"gpt-5.6-terra",input:1_000_000,output:0}), 2)
  assert.equal(usageCost({...row, model:"unlisted-model"}), null)
  for (const invoiceUsd of [null,NaN,-1,Infinity]) assert.equal(usageCost({...row,invoiceUsd}), null)
  const s = summarizeCosts([row, {...row, invoiceUsd: null}, {...row, metered: false, outcome: "failed", invoiceUsd: null},
    {...row, invoiceUsd:0.00132, model:"gemini-3.5-flash-lite", outcome:"rejected"}])
  assert.equal(s.calls, 4)
  assert.equal(s.unmeteredCalls, 1)
  assert.deepEqual(s.unpriced, [{ model:omniModel,calls:1 }])
  assert.equal(s.rejectedUsd, 0.00132)
  assert.equal(s.usd, row.invoiceUsd! + 0.00132)
  assert.deepEqual(s.byStage, [{key:"videos",calls:4,missingCalls:2,usd:s.usd}])
  assert.deepEqual(s.byModel.map(r => [r.key,r.missingCalls]), [[omniModel,2],["gemini-3.5-flash-lite",0]])
})
