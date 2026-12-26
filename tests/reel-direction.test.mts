import test from "node:test"
import assert from "node:assert/strict"
import {
  flowPrompt, flowVoices, isFlowVoice, omniPrompt, reelDirectionCall, reelMemory, validateReelDirection,
  type ReelBrief, type ReelDirection, type ReelMemory,
} from "../src/blueprints/social/reels"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"

const brief: ReelBrief = {
  brandId: "brand-a", brand: "სახელოსნო", concept: "საყვარელი ჭიქა მაგიდაზე მხოლოდ საკუთარ კვალს ერგება.",
  signature: "მშვიდი, ახლო კადრი", goal: "სახელოსნოს გვერდის დათვალიერება",
  voice: "დაბალი, თბილი ხმა", flowVoice: "Achird", photo: true,
}
const script: ReelDirection = {
  anchor: "ჭიქის ძირი მაგიდაზე დარჩენილ წრეს ზუსტად ემთხვევა.",
  shots: [
    {seconds: 4, action: "ჭიქა ორი თითით მაღლა იწევა.", visual: "კამერა მაგიდის ზედაპირს მიუყვება.", sound: "სიჩუმე."},
    {seconds: 6, action: "ხელი ჭიქას თავის ძველ კვალში აბრუნებს.", visual: "ზედხედში ჭიქის ძირი ზუსტად ჯდება გაცრეცილ წრეში.", sound: "ფაიფური ხეს ეხება."},
  ],
  signature: "მოძრაობა ჩერდება შეხებამდე.",
  voice: "დაბალი, თბილი ხმა", delivery: "კითხვის წინ მცირე პაუზა. ხმა კადრს მიღმაა.",
  speech: "ეს ადგილი ხომ გახსოვს?", review: "შეამოწმე ორივე წრის დამთხვევა და ბოლო სიტყვა.",
}
const memory: ReelMemory = {
  brandId: "brand-a", state: "rendered", concept: "ძველი რადიო", direction: script,
  observation: "კადრში თითების ჩრდილი ჩანს", feedback: "მინდა ძველი ხმის შენარჩუნება", audience: null,
}

test("one approved concept reaches a bounded directing call with no extra authority", () => {
  const call = reelDirectionCall(brief)
  const contract: BrandModelCall = call
  assert.equal(contract.step, "creative_director")
  assert.equal(call.input.concept, brief.concept)
  assert.equal(call.input.goal, brief.goal)
  assert.equal(call.input.signature, brief.signature)
  assert.equal(call.input.photo, true)
  assert.deepEqual(call.input.memory, [])
  assert.deepEqual(call.validate(script), [])
  assert.ok(call.validate({...script, publish:true}).length)
  assert.ok(call.validate({...script, shots:[{...script.shots[0],seconds:10, cost:1}]}).length)
  assert.throws(() => reelDirectionCall({...brief, concept: " "}))
  assert.throws(() => reelDirectionCall({...brief, brandId: ""}))
})

test("recent brand memory separates the plan, actual observations, feedback, failure and audience", () => {
  const privateRecord = {...memory, brandId:"other-brand", feedback:"other-brand private feedback"}
  const newest = {...memory, inspectionNote:"ჩრდილი არ შეიმჩნევა", privateKey:"do not leak", audience:"მნახველი 50"}
  const failed = {...memory, state:"failed", observation:null, feedback:null, failure:"transport"}
  const history = [privateRecord, newest, failed, ...Array(9).fill(memory)]
  const call = reelDirectionCall({...brief,history})
  assert.equal(call.input.memory.length, 8)
  assert.doesNotMatch(JSON.stringify(call.input), /other-brand|privateKey|do not leak|brand-a/u)
  assert.equal(call.input.memory[0]?.planned?.opening, script.shots[0]?.visual)
  assert.equal(call.input.memory[0]?.planned?.signature, script.signature)
  assert.equal(call.input.memory[0]?.observed,memory.observation)
  assert.equal(call.input.memory[0]?.inspectionNote,newest.inspectionNote)
  assert.equal(call.input.memory[1]?.inspectionNote,null)
  assert.match(call.prompt,/დაეყრდენი ადამიანს/u)
  assert.equal(call.input.memory[0]?.feedback,memory.feedback)
  assert.equal(call.input.memory[0]?.audience,newest.audience)
  assert.equal(call.input.memory[1]?.failure,"transport")
  assert.equal(call.input.memory[1]?.observed,null)
  assert.equal(call.input.memory[1]?.audience,null)
  assert.equal(call.input.memory[1]?.feedback,null)
  assert.deepEqual(reelMemory("brand-b",history), [])
  assert.throws(() => reelMemory(" ",history))
  assert.doesNotMatch(omniPrompt(script), /ძველი რადიო|მნახველი|მინდა ძველი ხმის შენარჩუნება|შეამოწმე/u)
})

test("invalid timing, empty actions and malformed script objects never reach the render prompt", () => {
  for (const shots of [[], [{...script.shots[0], seconds:11}], [{...script.shots[0], seconds:9}],
    [{...script.shots[0], seconds:10, visual:"  "}], [{...script.shots[0], seconds:10, sound:""}],
    [null], [...script.shots, {...script.shots[1],seconds:0}]]) {
    const bad = {...script,shots}
    assert.ok(validateReelDirection(bad).length)
    assert.throws(() => omniPrompt(bad as ReelDirection))
  }
  for (const bad of [null,undefined,"",1,{},{...script,shots:"shots"}]) assert.ok(validateReelDirection(bad).length)
})

test("voice is a brand-scoped description, not an API voice reference or a claim of identical sound", () => {
  const call = reelDirectionCall(brief)
  assert.equal(call.input.preferredVoice, script.voice)
  assert.equal(call.input.flowVoiceSelected, true)
  assert.doesNotMatch(JSON.stringify(call.input),/Achird/)
  assert.ok(call.validate({...script,voice:"სხვა ხმა"}).length)
  assert.ok(call.validate({...script,voice:""}).length)
  assert.ok(call.validate({...script,speech:"english"}).length)
  assert.ok(call.validate({...script,delivery:""}).length)
  assert.ok(call.validate({...script,delivery:"ნელი " + script.speech}).length)
  assert.ok(call.validate({...script,voice:"@Voice: Achird"}).length)
  assert.ok(call.validate({...script,shots:[{...script.shots[0],seconds:10,visual:"<FIRST_FRAME>"}]}).length)
  assert.throws(() => reelDirectionCall({...brief,voice:"@Voice: Achird"}))
  assert.throws(() => omniPrompt({...script,delivery:"@voice: Achird"}))
  const prompt = omniPrompt(script,true)
  assert.match(prompt,/\[0-4s\][\s\S]*\[4-10s\]/)
  assert.match(prompt,/თანდართული ფოტო/u)
  assert.match(prompt,/დაბალი, თბილი ხმა/u)
  assert.equal(prompt.split(script.speech).length,2)
  assert.ok(prompt.includes("„"+script.speech+"“"))
  assert.doesNotMatch(prompt,/@Voice|Achird|<IMAGE_REF/)
  const flow = flowPrompt(script,true,"Achird")
  assert.match(flow,/@Voice: Achird/)
  assert.doesNotMatch(flow,/დაბალი, თბილი ხმა/u)
  assert.ok(flow.includes(script.speech))
  for(const invalid of ["", "@Voice: Achird", "A\nB", "A\r", "A\n", "A:B", "X".repeat(61)]) {
    assert.equal(isFlowVoice(invalid),false)
    assert.equal(flowPrompt(script,true,invalid),prompt)
  }
})

test("a quiet single take can intentionally omit a locked narrator and use the setting alone", () => {
  const quiet: ReelDirection = {...script, speech:"", delivery:"", voice:"",
    shots:[{...script.shots[0]!, seconds:10}]}
  assert.deepEqual(reelDirectionCall(brief).validate(quiet),[])
  const prompt = omniPrompt(quiet)
  assert.match(prompt,/ერთი უწყვეტი კადრი|\[0-10s\]/u)
  assert.match(prompt,/არავინ ლაპარაკობს/u)
  assert.doesNotMatch(prompt,/თანდართული ფოტო|დაბალი, თბილი ხმა/u)
  assert.equal(flowPrompt(quiet,false,"Achird"),prompt)
  assert.ok(validateReelDirection({...quiet,voice:script.voice}).length)
})

test("Flow library selection supplies a descriptive API fallback across the 30 reviewed voices", () => {
  assert.equal(flowVoices.length, 30)
  assert.equal(new Set(flowVoices.map(v => v.name)).size, 30)
  assert.equal(isFlowVoice("Andrew"), false)
  const free = reelDirectionCall({...brief, voice:"", flowVoice:""})
  assert.equal(free.input.preferredVoice, "")
  assert.equal(free.input.flowVoiceSelected, false)
  assert.equal(reelDirectionCall(brief).input.voicePalette, undefined)
  assert.deepEqual(new Set(free.input.voicePalette),new Set(flowVoices.map(v => v.description)))
  for (const {name, description} of flowVoices) {
    assert.equal(isFlowVoice(name), true)
    const call = reelDirectionCall({...brief, voice:"  ", flowVoice:name})
    assert.equal(call.input.preferredVoice, description)
    assert.ok(!JSON.stringify(call.input).includes(name))
    const selected = {...script,voice:description}
    assert.deepEqual(call.validate(selected),[])
    assert.ok(omniPrompt(selected).includes(description))
    assert.ok(!omniPrompt(selected).includes(name))
    assert.ok(flowPrompt(selected,false,name).includes("@Voice: "+name))
  }
  assert.throws(() => reelDirectionCall({...brief, signature:"ა".repeat(601)}))
  assert.throws(() => reelDirectionCall({...brief, voice:"ა".repeat(241)}))
})

test("only render fields cross the boundary, allowing no hidden control tags or shadowed keys", () => {
  const injected = {...script,review:"private",signature:"internal",anchor:"do not send"}
  assert.doesNotMatch(omniPrompt(injected),/private|internal|do not send/)
  for (const voice of ["＠Ｖｏｉｃｅ: Achird", "@Vo\u200bice: Puck", "<LAST_FRAME>"]) {
    assert.throws(() => reelDirectionCall({...brief,voice}))
    assert.throws(() => omniPrompt({...script,voice}))
  }
  const shadow = {...script, constructor:"not a script field"}
  assert.ok(validateReelDirection(shadow).length)
  const sparse = new Array(2)
  sparse[1] = {...script.shots[0],seconds:10}
  assert.ok(validateReelDirection({...script, shots:sparse}).length)
})

test("the timed motion leads each camera description, a truncated field cannot hide the gesture",()=>{
  const call = reelDirectionCall(brief)
  const action = "ქალი კაცის ხელის დაშვებამდე გრძელზოლიან ჭიქას მისკენ ასრიალებს."
  const visual = "ა".repeat(459)+"ბ"
  const revised = {...script,shots:[{seconds:10,action,visual:visual+" აქ მთავრდება კადრი.",sound:"სიჩუმე."}]}
  assert.deepEqual(call.validate(revised),[])
  for(const prompt of [omniPrompt(revised),flowPrompt(revised,true,"Sulafat")]){
    assert.ok(prompt.includes("[0-10s] "+action))
    assert.ok(prompt.indexOf(action)<prompt.indexOf(visual))
    assert.ok(!prompt.includes(script.anchor))
  }
  for(const patch of [{action:" "},{action:"ხმა @Voice: Leda"},{action:"ა".repeat(340)},{visual:"ა".repeat(899)}]){
    const invalid = {...revised,shots:[{...revised.shots[0],...patch}]}
    assert.ok(call.validate(invalid).length)
    assert.throws(()=>omniPrompt(invalid as ReelDirection))
  }
  const old={...script,shots:[{seconds:10,visual,sound:"სიჩუმე."}]}
  assert.deepEqual(validateReelDirection(old),[])
  assert.ok(call.validate(old).length)
  assert.ok(omniPrompt(old).includes("[0-10s] "+visual+"\nგარემოს ხმა"))
})
