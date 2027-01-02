import assert from "node:assert/strict"
import test from "node:test"
import { advanceEditorial } from "../src/application/weekly-planning/editorial"
import { originalIssues } from "../src/application/weekly-planning/author-week"
import { emptyPosts, type PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { regularFeedPilot } from "../src/blueprints/social/regular-feed"
import { individualMember } from "../src/application/team/member"
import { createBrandReasoner,type BrandModelCall,type BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture,planningFixture } from "./weekly-planning-fixture"

const strategy={audience:"მკითხველი",attention:"სახელოსნოში",experience:"დაკვირვება",uncertainty:"საცდელი"}
const decision={role:"დაკვირვება",reason:"ნივთს სხვა თვალით დაინახავს.",posts:[{
  concept:"ხის სახელური ახლოდან, უცნობი ანაბეჭდით.",format:"image",producer:"illustrator",ideaKey:null,
  directionKey:"d1",purpose:"interest",share:null,date:"2026-09-10",signal:"ჩერდება მასალასთან",reaction:"ამჩნევს კვალს",
}]}
const image={title:"სახელური",format:"image",date:"2026-09-10",caption:"ეს საიდან მოხვდა აქ?",
  frames:["კადრის კიდეში ხელი ჩანს."],sound:null,needs:"შიდა შენიშვნა",slides:[]}
const stepNames=["facebook","instagram"]
const plan=async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.cadence={facebook:1,instagram:1}
  run.payload.objective={...run.payload.objective!,objective:"OLD_WEEKLY_TARGET"}
  run.payload.priorWeeks=[{week:"2026-08-24",directions:["OLDESTORY"]}] as typeof run.payload.priorWeeks
  return run
}
const unused=async()=>{throw Error("Unrequested idea pool")}
test("new authored mode checkpoints full independent pages before schedule and anonymizes the reader's view",{skip:!regularFeedPilot},async()=>{
  const run=await plan()
  let payload:PostsPayload=emptyPosts()
  const calls:string[]=[]
  let reads=0
  const previous=[{caption:"BOTH_LAST_WEEK",publication:"unknown"}]
  const reason:BrandReasoner=async<T,>(call:BrandModelCall)=>{
    calls.push(call.step)
    const raw=JSON.stringify(call.input)
    const ch=call.step.includes("facebook")?"facebook":"instagram"
    const own=ch==="facebook"?"FIRST_CHANNEL":"SECOND_CHANNEL"
    function get() {
      if(call.step==="weekly_editor_brief")return {creative:"",channels:{facebook:"",instagram:""}}
      if(call.step==="author_week_strategy") {
        assert.doesNotMatch(raw,/OLD_WEEKLY_TARGET|OLDESTORY/)
        return {facebook:strategy,instagram:strategy}
      }
      if(call.step==="author_week_read") {
        assert.match(raw,/FIRST_CHANNEL/)
        assert.match(raw,/SECOND_CHANNEL/)
        assert.doesNotMatch(raw,/შიდა შენიშვნა|რეაქცია|დაკვირვება|BOTH_LAST_WEEK|OLD_WEEKLY_TARGET|reaction|signal|reason|needs/)
        return {facebook:null,instagram:null}
      }
      if(call.step.startsWith("author_week_")) {
        assert.doesNotMatch(raw,/OLD_WEEKLY_TARGET/)
        assert.ok(!raw.includes(ch==="facebook"?"SECOND_CHANNEL":"FIRST_CHANNEL"))
        if(call.step.endsWith("_read")) {
          assert.match(raw,/BOTH_LAST_WEEK/)
          assert.doesNotMatch(raw,/OLDESTORY/)
          return {reflection:"CARE_"+own}
        }
        if(call.step.endsWith("_sketches")){
          assert.match(raw,/CARE_/)
          assert.doesNotMatch(raw,/OLDESTORY/)
          assert.equal((call.prompt.match(/^- /gm)??[]).length,43)
          assert.ok(call.validate?.({sketches:Array(10).fill("იგივე")}).length)
          return {sketches:Array.from({length:10},(_,i)=>own+i)}
        }
        if(call.step.endsWith("_page")) {
          assert.match(raw,/OLDESTORY/)
          assert.ok(raw.includes(own+9))
          assert.ok(call.validate?.({posts:[{...image,date:"2026-09-14"}]}).length)
          assert.ok(call.validate?.({posts:[{...image,format:"reel",frames:[]}]}).length)
          return {posts:[{...image,caption:own}]}
        }
        if(call.step.endsWith("_describe")){
          assert.ok(raw.includes(own))
          assert.ok(call.validate?.({...decision,posts:[{...decision.posts[0],date:"2026-09-11"}]}).length)
          return structuredClone(decision)
        }
      }
      if(call.step==="weekly_editor_coordinate")return {facebook:{mandatory:null,suggestion:null},instagram:{mandatory:null,suggestion:null}}
      if(call.step==="weekly_editor_confirm")return {result:"მზადაა.",comparison:"განსხვავდება.",unresolved:null}
      throw Error(call.step)
    }
    return get() as T
  }
  for(let i=0;i<23 && !payload.channelPlan;i++) {
    const n=calls.length
    await advanceEditorial(run,payload,()=>reason,unused,{start:i===0,readPrevious:async()=>{reads++;return previous}})
    assert.ok(calls.length-n<=1)
    payload=JSON.parse(JSON.stringify(payload))
  }
  assert.equal(reads,1)
  assert.equal(payload.editorial?.selections?.c1?.original?.caption,"FIRST_CHANNEL")
  assert.equal(payload.editorial?.selections?.c2?.original?.caption,"SECOND_CHANNEL")
  for(const ch of stepNames) {
    const stages=calls.filter(s=>s.includes("_"+ch+"_"))
    assert.deepEqual(stages,["read","sketches","page","describe"].map(s=>"author_week_"+ch+"_"+s))
  }
  assert.ok(calls.indexOf("author_week_instagram_page")<calls.indexOf("author_week_facebook_describe"))
  assert.equal(new Set(calls).size,calls.length)
})

test("without earlier work skip reflection; invalid input leaves the pending stage resumable",{skip:!regularFeedPilot},async()=>{
  const run=await plan()
  run.payload.priorWeeks=[]
  run.payload.cadence={facebook:1,instagram:0}
  const payload=emptyPosts()
  const calls:string[]=[]
  const reason:BrandReasoner=async<T,>(call:BrandModelCall)=>{
    calls.push(call.step)
    if(call.step==="author_week_strategy")return {facebook:strategy} as T
    assert.equal(call.step,"author_week_facebook_sketches")
    return {sketches:[]} as T
  }
  await advanceEditorial(run,payload,()=>reason,unused,{start:true,readPrevious:async()=>[]})
  await advanceEditorial(run,payload,()=>reason,unused)
  for(let i=0;i<2;i++)await assert.rejects(advanceEditorial(run,payload,()=>reason,unused),/MODEL_CONTRACT/)
  assert.deepEqual(calls,["author_week_strategy","author_week_facebook_sketches","author_week_facebook_sketches"])
  assert.deepEqual(payload.editorial?.authorWeek?.reflections,{})
})

test("explicit commercial requests retain the original workflow and never read authored history",{skip:!regularFeedPilot},async()=>{
  const run=await plan()
  run.payload.priority="მინდა ცალკე სარეკლამო პოსტი ფეისბუკზე"
  const payload=emptyPosts()
  const reason:BrandReasoner=async<T,>()=>({creative:"",channels:{facebook:"",instagram:""},orderedSales:{facebook:true,instagram:false}} as T)
  await advanceEditorial(run,payload,()=>reason,unused,{start:true,readPrevious:unused})
  assert.equal(payload.editorial?.authorWeek,undefined)
})
test("wordless photos are intentional, stage directions are not slide copy",()=>{
  assert.deepEqual(originalIssues({...image,frames:["ერთი","ორი"],slides:[{heading:"",body:""},{heading:"",body:""}]},"carousel"),[])
  assert.ok(originalIssues({...image,sound:"ხმა"},"image").length)
  assert.ok(originalIssues({...image,caption:""},"image").length)
  assert.ok(originalIssues({...image,caption:"",slides:[{heading:"",body:""}]},"story").length)
})

test("the blind reader gets neither profile, shared history nor lookup tools at transport",async()=>{
  let requests=0
  const reason=createBrandReasoner(async()=>{},{
    apiKey:"local-test",model:"gpt-6.3-astra",assistant:async()=>{throw Error("no lookup")},
    teamContext:async()=>{throw Error("blind reader cannot see the week cache")},
    fetch:async(_,init)=>{
      requests++
      assert.doesNotMatch(String(init!.body),/ask_unda_assistant|privateUndaDirectory|weeklyGoal|privateAssistantResult/)
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:'{"ok":true}'}]}]})
    },
  })
  const call={step:"author_week_read",version:"author-week-v1",prompt:"Read the page.",input:{pages:{}},schema:{type:"object",properties:{ok:{type:"boolean"}},additionalProperties:false,required:["ok"]}}
  assert.equal(individualMember(call),undefined)
  assert.deepEqual(await reason(call),{ok:true})
  assert.equal(requests,1)
  const write={...call,step:"author_week_facebook_page",input:{channel:"facebook"}}
  assert.equal(individualMember(write),"facebook")
  assert.equal(individualMember({...write,input:{channel:"instagram"}}),undefined)
})
