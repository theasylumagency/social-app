import assert from "node:assert/strict"
import test from "node:test"
import sharp from "sharp"
import { omniPrompt, reelDirectionCall, type ReelDirection } from "../src/blueprints/social/reels"
import { clip, fake } from "./omni-fixtures.mjs"
import { prepareOmniRequest, renderOmni } from "../src/infrastructure/omni"
import { omniMeter } from "../src/infrastructure/omni/meter"
import { inspectOmniVideo } from "../src/infrastructure/omni/mp4"
import { observeOmni } from "../src/infrastructure/omni/observe"

const brief = {brandId:"brand",brand:"ბრენდი",concept:"კარის გაღება"}
function direction(...durations:number[]):ReelDirection {
  return {anchor:"კარი",speech:"",delivery:"",voice:"",signature:"გაჩუმება",review:"ხმა",
    shots:durations.map(seconds=>({seconds,action:"კარი იღება.",visual:"ისარი",sound:"ჭრიალი"}))}
}

test("the agreed shot length reaches the direction, prompt and request, with one to three references",async()=>{
  const photo = {mimeType:"image/png",data:await sharp({create:{width:4,height:4,channels:3,background:"red"}}).png().toBuffer()}
  for (const seconds of [3,8,11,15]) {
    const call = reelDirectionCall({...brief,seconds})
    const d = direction(seconds)
    assert.deepEqual(call.validate(d),[])
    assert.ok(call.validate(direction(10)).length)
    assert.ok(call.prompt.includes("ზუსტად "+seconds+" წამი"))
    const prompt = omniPrompt(d,3,seconds)
    assert.ok(prompt.includes(seconds+"-წამიანი"))
    assert.ok(prompt.includes("[0-"+seconds+"s]"))
    assert.throws(()=>omniPrompt(d,3,10))
    const body = JSON.parse((await prepareOmniRequest({prompt,photos:[photo,photo,photo],seconds})).toString())
    assert.equal(body.response_format.duration,seconds+"s")
    assert.equal(body.input.filter((i:{type:string})=>i.type==="image").length,3)
  }
  const multi = reelDirectionCall({...brief,seconds:15,multiSegment:true})
  assert.equal(multi.prompt.includes("ზუსტად 15 წამი"),false)
  assert.deepEqual(multi.validate(direction(7,8)),[])
  const prompt = omniPrompt(direction(7,8),1,15)
  assert.ok(prompt.includes("[7-15s]"))
  for(const seconds of [NaN, -1, 2, 3.5, 16, 23, Infinity]){
    assert.throws(()=>reelDirectionCall({...brief,seconds}))
    await assert.rejects(prepareOmniRequest({prompt,photo,seconds}),{code:"invalid_input"})
  }
  for(const photos of [[],[photo,photo,photo,photo]])
    await assert.rejects(prepareOmniRequest({prompt,photos,seconds:15}),{code:"invalid_input"})
  const legacy = JSON.parse((await prepareOmniRequest({prompt:"legacy",photo})).toString())
  assert.equal(legacy.response_format.duration,"10s")
  assert.deepEqual(reelDirectionCall(brief).validate(direction(10)),[])
})

test("missing token breakdown is inferred only for the requested number of video seconds",()=>{
  const output = 5792 * 8
  const u = {total_input_tokens:100,total_output_tokens:output,total_tokens:output+100}
  assert.equal(omniMeter(u,"render",8).costUsd,(300+24*output)/2_000_000)
  assert.equal(omniMeter(u,"render",15).costUsd,null)
  assert.equal(omniMeter(u).costUsd,null)
  assert.equal(omniMeter({...u,output_tokens_by_modality:[{modality:"video",tokens:output}]}).costUsd,
    (300+24*output)/2_000_000)
})

test("the requested duration is used to meter successful, wrong-length and rejected provider responses",async t=>{
  const output = 5792 * 8
  const usage = {total_input_tokens:100,total_output_tokens:output,total_tokens:output+100}
  const costUsd = (300+24*output)/2_000_000
  const photo = {mimeType:"image/png",data:await sharp({create:{width:4,height:4,channels:3,background:"red"}}).png().toBuffer()}
  let ticks=8000,status=200
  const calls = fake(t,()=>({status,body:{usage,output_video:{data:clip(720,ticks).toString("base64")}}}))
  const render=()=>renderOmni({prompt:"კარი იღება",photo,seconds:8})
  const result=await render()
  assert.equal(result.seconds,8)
  assert.equal(result.costUsd,costUsd)
  ticks=10000
  await assert.rejects(render(),{code:"invalid_output",costUsd})
  status=400
  await assert.rejects(render(),{code:"provider",costUsd})
  assert.equal(calls.length,3)
})

test("one Omni clip is checked against its own duration, a finished film against its full plan",async t=>{
  assert.equal(inspectOmniVideo(clip(720,14990),15).seconds,14.99)
  assert.throws(()=>inspectOmniVideo(clip(),15))
  assert.throws(()=>inspectOmniVideo(clip(720,23000),23))
  const calls=fake(t,()=>({body:{output_text:"კარი იღება."}}))
  const film=clip(720,23000)
  await assert.rejects(observeOmni(film,direction(15),[direction(15),direction(10)]),{code:"invalid_input"})
  await assert.rejects(observeOmni(film,direction(23)),{code:"invalid_input"})
  const directions=[direction(15),direction(8)]
  await observeOmni(film,directions[0]!,directions)
  assert.equal(calls.length,1)
  const request=JSON.parse(calls[0]!.body!.toString())
  assert.deepEqual(JSON.parse(request.input[1].text.split("\n")[1]),{segments:directions})
})
