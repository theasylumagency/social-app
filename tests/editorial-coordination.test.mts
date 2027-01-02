import assert from "node:assert/strict"
import test from "node:test"
import { advanceEditorial, validateChannelDecision } from "../src/application/weekly-planning/editorial"
import { CALENDAR_INSTRUCTIONS } from "../src/application/weekly-planning/idea-bank"
import { editorialSharing, editorialSummary, type ChannelDecision, type Placement } from "../src/blueprints/social/weekly-planning/editorial"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import { operatingRuleScope, type OperatingRule } from "../src/core/domain/operating-policy"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"

const decision=(posts:Placement[]):ChannelDecision=>({
  role:"გაცნობა",reason:"ნივთის მფლობელი ნაკერის მდგომარეობას ახლოდან დაინახავს.",posts,
})
const motion:Placement={
  date:"2026-09-10",format:"reel",producer:"video",ideaKey:"i1",directionKey:"d1",purpose:"interest",share:null,
  concept:"ერთი ნაკერის ორი ახლო ხედი, როცა კამერა მოძრაობს.",visualPreview:"ნაკერს ორი მხრიდან ვხედავთ.",
  signal:"ფოტოები შესაბამისი ხედებით",reaction:"გამოგზავნის ორ ფოტოს",
}
const graphic:Placement={...motion,ideaKey:"i2",format:"carousel",producer:"illustrator",
  concept:"ნაკერის ორი მხარე რვეულის ცალკე გვერდებზე.",visualPreview:"რვეულის ორ გვერდზე დაზიანების ორივე მხარე ჩანს."}

test("long Georgian explanations must finish their thought and may exceed the old limit",()=>{
  const plan=decision([motion])
  plan.reason="ა".repeat(650)
  assert.ok(validateChannelDecision(plan,null).length)
  plan.reason+=". თვითონ დაზიანების მიზეზის შესახებ დასკვნას ვერ გავაკეთებთ."
  assert.deepEqual(validateChannelDecision(plan,null),[])
})

for(const both of [true,false]) test("shared production requires two independent decisions · "+(both?"agreed":"declined"), async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.production={aiVideo:true,instagramVideoStory:true,availableCredits:150,renewalAt:null,renewalConfirmed:false}
  let payload=emptyPosts()
  payload.studioReview=true
  const lead="ორი ხედის შედარებით მფლობელი მიხვდება, რომელი ფოტო გამოგვიგზავნოს."
  const description="ერთი ნაკერის ორივე მხარე ახლოდან."
  const directorNote="იქნებ ნაკერის შიდა მხარე მხოლოდ ბოლოს გამოჩნდეს?"
  const calls:string[]=[]
  function result(call:BrandModelCall) {
    const raw=JSON.stringify(call.input)
    assert.doesNotMatch(raw,/availableCredits|renewalAt/)
    assert.equal(raw.includes(directorNote),call.step.startsWith("channel_"),call.step)
    calls.push(call.step)
    switch(call.step) {
      case "weekly_editor_brief": return {creative:"ორი ხედი",channels:{facebook:"დაზიანება",instagram:"ფაქტურა"}}
      case "creative_director":
        assert.match(call.prompt,/Omni/)
        return {ideas:[{title:"ნაკერი",concept:"გადაბრუნება",condition:null,directorNote},
          {title:"რვეული",concept:"ორი გვერდი",condition:null,directorNote:null}]}
      case "channel_facebook_first":
        assert.ok(call.validate?.(decision([{...motion,share:"unknown"}])).length)
        assert.ok(call.validate?.(decision([{...motion,visualPreview:null}])).length)
        return {...decision([motion,graphic]),reason:"ფოტოზე ახლოდან დავაკვირდეთ ნაკერს. ".repeat(22).trim()}
      case "channel_instagram_first":
        assert.doesNotMatch(raw,/ფოტოზე ახლოდან დავაკვირდეთ/)
        return decision([{...motion,date:"2026-09-11"},graphic])
      case "director_discussion":
        assert.ok(call.prompt.includes(CALENDAR_INSTRUCTIONS))
        return {facebook:null,instagram:null}
      case "weekly_editor_coordinate": {
        const nomination=(id:string)=>({facebook:{mandatory:null,suggestion:null},
          instagram:{mandatory:null,suggestion:{note:null,sources:[{id,description},{id:"facebook-2",description:graphic.concept}]}}})
        assert.ok(call.validate?.(nomination("instagram-1")).length)
        return both ? nomination("facebook-1") : {...nomination("facebook-1"),facebook:{mandatory:null,suggestion:{
          note:null,sources:[{id:"instagram-1",description}],
        }}}
      }
      case "channel_facebook_reply":
      case "channel_instagram_reply": {
        const {offeredSources,original}=call.input as {offeredSources:{id:string}[];original:ChannelDecision}
        assert.deepEqual(offeredSources.map(s=>s.id),[both?"facebook-1":"instagram-1","facebook-2"])
        assert.ok(call.validate?.({revision:decision([{...graphic,share:offeredSources[0]!.id}])}).length)
        if (!both && call.step==="channel_instagram_reply") return {revision:null}
        return {revision:decision(original.posts.map((p,i)=>({...p,share:offeredSources[i]!.id})))}
      }
      case "weekly_editor_confirm":
        assert.equal((call.input as {productionCoordination:{agreed:number}}).productionCoordination.agreed,both?2:0)
        return {lead,result:"დაგეგმილია ოთხი განთავსება.",comparison:"თარიღები შენარჩუნდა.",unresolved:null,impact:null,affectedChannels:[]}
      default: throw Error("Unexpected model call "+call.step)
    }
  }
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>result(call) as T
  for(let i=0;!payload.channelPlan&&i<12;i++) {
    await advanceEditorial(run,payload,()=>reason,async()=>[])
    payload=JSON.parse(JSON.stringify(payload))
  }
  assert.equal(calls.filter(c=>c.endsWith("_reply")).length,2)
  assert.deepEqual(editorialSharing(payload.editorial!),{proposed:2,agreed:both?2:0})
  assert.equal(payload.editorial?.confirmation?.lead,lead)
  const selected=payload.editorial!.selections!
  assert.equal(selected.c1?.share,both?description:null)
  assert.equal(selected.c1?.sourceId,both?"facebook-1":undefined)
  assert.equal(selected.c3?.sourceId,selected.c1?.sourceId)
  assert.equal(selected.c3?.date,"2026-09-11")
  assert.equal(selected.c3?.visualPreview,motion.visualPreview)
  assert.doesNotMatch(editorialSummary(payload).join(" "),/facebook-1|facebook-2/)
})

test("one saved idea resumes at its author and a lone placement skips empty coordination",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.cadence={facebook:1,instagram:0}
  const payload=emptyPosts()
  payload.studioReview=true
  payload.editorial={active:["facebook"],videoPaused:false,briefs:{creative:"",channels:{}},first:{},replies:{},
    ideas:[{title:"რვეული",concept:"ორი გვერდი",condition:null}]}
  const calls:string[]=[]
  function result(call:BrandModelCall) {
    calls.push(call.step)
    switch(call.step) {
      case "channel_facebook_first": {
        const [idea]=(call.input as {ideas:{ideaKey:string;directorNote?:string|null}[]}).ideas
        assert.equal(idea?.ideaKey,"i1")
        assert.equal(idea?.directorNote ?? null,null)
        return decision([{...graphic,ideaKey:"i1"}])
      }
      case "director_discussion": return {facebook:null}
      case "weekly_editor_confirm":
        return {lead:"ერთი ნივთის ორი მხარე.",result:"ერთი პოსტია დაგეგმილი.",comparison:"გეგმა უცვლელია.",unresolved:null,impact:null,affectedChannels:[]}
      default: throw Error("Unexpected model call "+call.step)
    }
  }
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>result(call) as T
  for(let i=0;!payload.channelPlan&&i<5;i++) await advanceEditorial(run,payload,()=>reason,async()=>[])
  assert.deepEqual(calls,["channel_facebook_first","director_discussion","weekly_editor_confirm"])
  assert.deepEqual(payload.editorial.assignment,{facebook:{mandatory:null,suggestion:null}})
  assert.equal(payload.editorial.selections?.c1?.ideaKey,"i1")
})

test("even one placement gets coordination if the owner gave an instruction",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.cadence={facebook:1,instagram:0}
  run.payload.editorInstructions=["ამ კვირაში ფასი არსად დაწეროთ."]
  const payload=emptyPosts()
  payload.editorial={active:["facebook"],videoPaused:false,briefs:{creative:"",channels:{}},
    first:{facebook:decision([graphic])},replies:{},ideas:[],opinion:{facebook:null}}
  const calls:string[]=[]
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>{
    calls.push(call.step)
    assert.match(call.prompt,/brand's continuing contact and coordinator/)
    assert.match(call.prompt,/Do not propose a creative fix/)
    return {facebook:{mandatory:"ფასი გამოტოვეთ.",suggestion:null}} as T
  }
  await advanceEditorial(run,payload,()=>reason,async()=>[])
  assert.deepEqual(calls,["weekly_editor_coordinate"])
  assert.equal(payload.editorial.assignment?.facebook?.mandatory,"ფასი გამოტოვეთ.")
})

test("one goal reaches each peer directly, and an explicit same-page suggestion is advice",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const p=run.payload, goal=p.objective!.objective
  p.directions=[{...p.directions[0]!,direction:"internal mapping only"}]
  p.cadence={facebook:2,instagram:0}
  p.socialStrategy!.payload.proposal!.weeklyBrief={week:run.week,goal,audience:"მფლობელები",
    byChannel:[{channel:"facebook",audience:"ხელოსნები"},{channel:"instagram",audience:"მყიდველები"}]}
  const payload=emptyPosts()
  payload.studioReview=true
  const original=decision([{...graphic,ideaKey:null},{...graphic,date:"2026-09-11",ideaKey:null,
    concept:graphic.concept.replace(".", "!"),visualPreview:"სხვა ხედით ჩანს."}])
  const calls:string[]=[]
  const result=(call:BrandModelCall)=>{
    calls.push(call.step)
    const input=call.input as {goal:string;brief?:string;audience:{assigned:string};channelAudiences?:unknown;editor?:{mandatory:string|null;suggestion:string}}
    assert.equal(input.goal,goal)
    assert.equal(input.brief,undefined)
    assert.doesNotMatch(JSON.stringify(input),/internal mapping only|მყიდველები/)
    switch (call.step) {
      case "creative_director":
        assert.deepEqual(input.channelAudiences,{facebook:"ხელოსნები"})
        return {ideas:[]}
      case "channel_facebook_first":
        assert.equal(input.audience.assigned,"ხელოსნები")
        assert.equal(input.channelAudiences,undefined)
        return original
      case "director_discussion": return {facebook:null}
      case "weekly_editor_coordinate":
        assert.ok(call.validate?.({facebook:{mandatory:"შეცვალე სიუჟეტი",suggestion:null}}).length)
        return {facebook:{mandatory:null,suggestion:{note:"შეადარე 2026-09-10, 2026-09-11.",sources:[]}}}
      case "channel_facebook_reply":
        assert.equal(input.editor?.mandatory,null)
        assert.match(input.editor!.suggestion,/2026-09-10, 2026-09-11/)
        return {revision:null}
      case "weekly_editor_confirm":
        return {lead:"ერთი ნივთი სხვადასხვა ხედით.",result:"სერია გრძელდება.",comparison:"ორივე თარიღი შენარჩუნდა.",unresolved:null,impact:null,affectedChannels:[]}
      default: throw Error("Unexpected model call "+call.step)
    }
  }
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>result(call) as T
  for(let i=0;!payload.channelPlan&&i<8;i++) await advanceEditorial(run,payload,()=>reason,async()=>[])
  assert.deepEqual(calls,["creative_director","channel_facebook_first","director_discussion","weekly_editor_coordinate",
    "channel_facebook_reply","weekly_editor_confirm"])
  assert.equal(payload.channelPlan?.channels[0]?.count,2)
  assert.equal(payload.editorial?.confirmation?.unresolved,null)
})

test("the editor can contribute a scoped finding without new goals or an assignment for every page",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const payload=emptyPosts()
  run.payload.evidence=["2026-08-24","2026-08-31",run.week].map((week,i)=>({
    week,reviewedAt:run.createdAt,availability:i===0?"unavailable":"available",
    observations:[{level:"connected",source:"facebook",observation:"finding-"+i}],execution:[],unknowns:[],businessContext:"",
    privateDetail:"never disclose",
  }))
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>{
    assert.equal(call.step,"weekly_editor_brief")
    assert.match(JSON.stringify(call.input),/finding-1/)
    assert.doesNotMatch(JSON.stringify(call.input),/never disclose|finding-[02]/)
    return {creative:"",channels:{facebook:"ერთი გამოხმაურება ტენდენციას ვერ ადასტურებს.",instagram:""}} as T
  }
  await advanceEditorial(run,payload,()=>reason,async()=>[])
  assert.equal(payload.editorial?.briefs.creative,"")
  assert.equal(payload.editorial?.briefs.channels.instagram,"")
})

test("only a currently applicable binding rule can give the editor authority without a new request",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const payload=emptyPosts()
  const rule:OperatingRule={id:"rule",revision:1,sourceNoteId:"private-note",activatedAt:run.createdAt,deactivatedAt:null,
    status:"active",supersededBy:null,kind:"price",effect:"forbid",parameter:null,directive:"omit prices",
    scope:operatingRuleScope({channel:"instagram"})}
  payload.operatingRules=[rule,{...rule,directive:"obsolete",status:"reverted"},
    {...rule,directive:"ads only",scope:operatingRuleScope({contentType:"advertising"})},
    {...rule,directive:"price allowed",effect:"allow",scope:operatingRuleScope({channel:"facebook"})}]
  const suggestion=null
  const correction={facebook:{mandatory:null,suggestion},instagram:{mandatory:"ფასი არ მიუთითო.",suggestion}}
  const result=(call:BrandModelCall)=>{
    const input=JSON.stringify(call.input)
    assert.match(input,/omit prices/)
    assert.doesNotMatch(input,/obsolete|private-note|ads only/)
    if(call.step==="weekly_editor_brief") return {creative:"",channels:{facebook:"",instagram:"ფასი არ მიუთითო."}}
    assert.equal(call.step,"weekly_editor_coordinate")
    assert.ok(call.validate?.({...correction,facebook:correction.instagram}).length)
    return correction
  }
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>result(call) as T
  await advanceEditorial(run,payload,()=>reason,async()=>[])
  Object.assign(payload.editorial!,{ideas:[],first:{facebook:decision([]),instagram:decision([graphic])},opinion:{facebook:null,instagram:null}})
  await advanceEditorial(run,payload,()=>reason,async()=>[])
  assert.equal(payload.editorial?.assignment?.facebook?.mandatory,null)
  assert.equal(payload.editorial?.assignment?.instagram?.mandatory,correction.instagram.mandatory)
})

test("confirmation binds held drafts to the exact final selections and distinguishes a missing addition",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.priority="დამატებითი მასალა გამოფენაზე"
  run.payload.cadence={facebook:1,instagram:1}
  const payload=emptyPosts()
  payload.studioReview=true
  payload.editorial={active:["facebook","instagram"],videoPaused:false,briefs:{creative:"",channels:{}},
    first:{facebook:decision([graphic]),instagram:decision([graphic])},ideas:[],opinion:{},assignment:{},replies:{}}
  const reason:BrandReasoner=async<T,>(call:BrandModelCall)=>{
    assert.equal(call.version,"editor-confirm-v6")
    assert.deepEqual((call.input as {placementIndex:unknown}).placementIndex,[
      {channel:"facebook",position:1,key:"c1"},{channel:"instagram",position:1,key:"c2"}])
    const base={lead:"ორი დეტალი.",result:"ორი ჩანაფიქრი.",comparison:"ორი ხედვა.",unresolved:"გამოფენის ჩანაწერი ჯერ დასამატებელია."}
    const check=(scope:string,placements:string[],affectedChannels:string[])=>call.validate!({...base,impact:{scope,placements},affectedChannels})
    assert.deepEqual(check("placements",["c2"],["instagram"]),[])
    assert.ok(check("placements",["c2"],["facebook"]).length)
    assert.ok(check("placements",["c2","c2"],["instagram"]).length)
    assert.ok(check("placements",["c3"],["instagram"]).length)
    assert.ok(check("placements",[],[]).length)
    assert.ok(check("additional",["c1"],["facebook"]).length)
    assert.ok(check("week",[],["facebook"]).length)
    assert.deepEqual(check("week",[],[]),[])
    assert.ok(call.validate!({...base,impact:null,affectedChannels:[]}).length)
    return {...base,impact:{scope:"additional",placements:[]},affectedChannels:["facebook","instagram"]} as T
  }
  await advanceEditorial(run,payload,()=>reason,async()=>[])
  assert.deepEqual(payload.editorial.confirmation?.impact,{scope:"additional",placements:[]})
})
