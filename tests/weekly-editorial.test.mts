import {compilePostGenerationContext,compilePostEditorialContext} from "../src/blueprints/social/weekly-planning/post-context"
import test from "node:test"
import { regularFeedPilot, regularFeedBrief, regularFeedReview } from "../src/blueprints/social/regular-feed"
import assert from "node:assert/strict"
import {advanceEditorial,advanceScreenplay,holdUnmetObligation,editorialFormats,validateChannelDecision,type DeskRole} from "../src/application/weekly-planning/editorial"
import {advanceTeam,finishTeam,pendingTeamTasks} from "../src/application/weekly-planning/team"
import {advancePostSchedule,writePost} from "../src/application/weekly-planning/posts"
import {editorialSummary,type ChannelDecision,type Placement} from "../src/blueprints/social/weekly-planning/editorial"
import {emptyPosts,type PostChannel,type PostsBatch} from "../src/blueprints/social/weekly-planning/posts"
import {textReview} from "../src/infrastructure/postgres/editor-signoff"
import {validateSchema} from "../src/blueprints/social/brand-discovery/validation"
import {IDEA_CHECKS} from "../src/blueprints/social/ideas/review"
import type {BrandModelCall,BrandReasoner} from "../src/infrastructure/models/brand-reasoning"
import {completePlanningFixture,planningFixture} from "./weekly-planning-fixture"
import {copyFixture,scheduleFixture} from "./weekly-posts-fixture"

const base:Placement={concept:"აიღეთ ერთი სამუშაო ფოტო და აჩვენეთ ზუსტი დეტალი.",directionKey:"d1",purpose:"interest",
  signal:"რამდენი მკითხველი დასვამს საკუთარ კითხვას?",reaction:"დასვას საკუთარი კითხვა",date:"2026-09-12",producer:"photographer",
  format:"image",share:null,ideaKey:"i1"}
const answer=(posts:Placement[],reason:string):ChannelDecision=>({role:"გაცნობა",reason,posts})
const video:Placement={...base,format:"reel",producer:"video",date:"2026-09-10",concept:"საკუთარი ნივთის ერთი ფუნქცია მოძრაობაში",ideaKey:null}
const privateNote="მეტი ვიდეო მინდა"
const noBudget=(v:unknown)=>{
  assert.doesNotMatch(JSON.stringify(v),/availableCredits|illustrationReserve|videoCredits|renewalAt|prior-private|plannedVideoCredits|forecastFromPlan/)
}
const reason=(fn:(call:BrandModelCall)=>unknown):BrandReasoner=>async <T,>(call:BrandModelCall)=>{
  noBudget(call.input)
  const raw=fn(call)
  assert.deepEqual(validateSchema(raw,call.schema),[],call.step)
  const result=call.ground ? call.ground(raw,[]) : raw
  assert.deepEqual(call.validate?.(result)??[],[],call.step)
  return result as T
}

test("the editor alone sees client feedback. Only authors see director notes, reply when addressed, own their dates and send scripts to video",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const p=run.payload, proposal=p.socialStrategy!.payload.proposal!
  p.priority=privateNote
  p.production={aiVideo:true,instagramVideoStory:true,availableCredits:130,renewalAt:null,renewalConfirmed:false,
    deferred:[{title:"prior-private",goal:"private",renewalAt:null,fallback:"never"}]}
  proposal.channels.push({channel:"linkedin",action:"add",role:"პროფესიული რჩევა",reason:"მესაკუთრეები"})
  proposal.weeklyBrief={week:run.week,goal:p.objective!.objective,audience:"ბიზნესის მფლობელები",byChannel:[{channel:"instagram",audience:"ხელოსნები"}]}
  const photo={title:"ფოტო",concept:"ერთი დეტალი",condition:null}
  const unused={title:"მეორე",concept:"სხვადასხვა ხედი",condition:"საჭიროა ფოტოების გამოქვეყნების ნებართვა."}
  const ideas=[
    {...photo,directorNote:"იქნებ დეტალი თავიდან ჩრდილში დარჩეს და ბოლოს გამოჩნდეს?"},
    {...unused,directorNote:"საინტერესო იქნებოდა ერთი ნივთის დანახვა ორი ადამიანის თვალით."},
  ]
  let state=emptyPosts()
  const calls:string[]=[]
  const model=(role:DeskRole)=>reason(call=>{
    const text=JSON.stringify(call.input)
    assert.equal(text.includes(privateNote),role==="editor")
    if(regularFeedPilot && (role==="author" || role==="director")) {
      assert.equal(call.prompt.split(regularFeedBrief).length,2,call.step)
      if (call.step!=="creative_director") assert.ok(call.prompt.includes(regularFeedReview),call.step)
    }
    if(role==="author") {
      assert.match(call.prompt,/directorNote/)
      assert.deepEqual((call.input as {ideas:unknown}).ideas,ideas.map((idea,i)=>({ideaKey:"i"+(i+1),...idea})),call.step)
    } else {
      for(const idea of ideas) assert.equal(text.includes(idea.directorNote),false,call.step)
    }
    calls.push(call.step)
    switch(call.step) {
      case "weekly_editor_brief":
        assert.notEqual(call.validate?.({creative:privateNote,channels:{facebook:"fb",instagram:"ig",linkedin:"li"}}).length,0)
        return {creative:"კადრის ფიქრი",channels:{facebook:"fb",instagram:"ig",linkedin:"li"},
          ...(regularFeedPilot ? {orderedSales:{facebook:false,instagram:false,linkedin:false}} : {})}
      case "creative_director":
        assert.match(text,/from-bank/)
        assert.match(call.prompt,/directorNote/)
        assert.ok(validateSchema({ideas:[photo]},call.schema).length)
        assert.ok(validateSchema({ideas:[{...photo,directorNote:42}]},call.schema).length)
        assert.ok(call.validate?.({ideas:[{...photo,directorNote:privateNote}]}).length)
        return {ideas}
      case "channel_facebook_first":
        if (regularFeedPilot) assert.ok(call.validate!(answer([{...base,purpose:"sale"}],"არაა დაკვეთილი")).length)
        return answer([base],"first-facebook-plan")
      case "channel_instagram_first":
        assert.doesNotMatch(text,/first-facebook-plan/); assert.match(text,/ხელოსნები/)
        return answer([{...base,producer:"illustrator",date:"2026-09-08"}],"first-instagram-plan")
      case "channel_linkedin_first":
        assert.doesNotMatch(text,/first-facebook-plan|first-instagram-plan/)
        return answer([],"ამ კვირაში პროფესიული თემის საჭიროება არ გვაქვს.")
      case "director_discussion":
        assert.deepEqual((call.input as {ideas:unknown}).ideas,[{ideaKey:"i1",...photo},{ideaKey:"i2",...unused}])
        return {facebook:"სხვა მოქმედებაც შეიძლება გამოჩნდეს",instagram:null,linkedin:null}
      case "weekly_editor_coordinate":return {facebook:{mandatory:"მოამზადეთ დამატებით ერთი ვიდეო",suggestion:null},instagram:{mandatory:null,suggestion:null},linkedin:{mandatory:null,suggestion:null}}
      case "channel_facebook_reply":
        assert.doesNotMatch(text,/first-instagram-plan/)
        assert.match(text,/მოამზადეთ დამატებით/)
        return answer([base,video],"ავტორის პასუხი")
      case "weekly_editor_confirm":return {result:"დამატებულია ერთი რილსი.",comparison:"ვიდეო გაიზარდა ნულიდან ერთამდე.",unresolved:null}
    }
    throw Error(call.step)
  })
  for(let i=0;i<12&&!state.channelPlan;i++){
    await advanceEditorial(run,state,model,async()=>["from-bank"])
    state=JSON.parse(JSON.stringify(state))
  }
  assert.deepEqual(calls,["weekly_editor_brief","creative_director","channel_facebook_first","channel_instagram_first","channel_linkedin_first","director_discussion","weekly_editor_coordinate","channel_facebook_reply","weekly_editor_confirm"])
  assert.deepEqual(state.channelPlan!.channels.map(c=>c.count),[2,1,0])
  assert.deepEqual(state.editorial!.reserve,[unused])
  assert.equal(state.editorial!.first.facebook!.posts.length,1)
  assert.equal(editorialSummary(state).join("").includes(privateNote),false)
  const visible=JSON.stringify([editorialSummary(state),state.channelPlan,state.editorial!.selections,state.team])
  for(const idea of ideas) assert.equal(visible.includes(idea.directorNote),false)
  const team=state.team!
  assert.deepEqual(pendingTeamTasks(team).map(t=>t.stage),["check","check","check"])
  const completed=await advanceTeam(team,{brandId:run.brandId,week:run.week,directions:p.directions,objective:p.objective,production:p.production},
    ()=>reason(call=>{assert.doesNotMatch(JSON.stringify(call.input),/მეტი ვიდეო მინდა/);return {checks:IDEA_CHECKS,claims:[],findings:[]}}),
    async()=>true)
  assert.equal(completed,true)
  finishTeam(team,state,true)
  const render=reason(call=>{
    const input=call.input as {decisions:Record<string,{format:"image"|"reel";producer:string;dayOffset:number}>}
    assert.doesNotMatch(JSON.stringify(input),/მეტი ვიდეო მინდა/)
    const schedule=scheduleFixture()
    const posts=Object.entries(input.decisions).map(([key,row],i)=>{
      const post=schedule.posts[i]!,channel:PostChannel=key==="c3"?"instagram":"facebook"
      post.channels=[{channel,reason:"გაცნობა"}]
      post.format=row.format
      if(post.format==="reel")post.visual={kind:"video",source:"illustrative",description:"ნივთის მოძრაობა",frames:["კადრი"],aspectRatio:"9:16"}
      if(row.producer==="photographer")post.visual.kind="photo"
      post.creativeDirectionKey=key
      post.directionKey="d1"
      post.dayOffset=row.dayOffset
      post.videoFallback=null
      return {...post,consideration:{readerInterest:"ფუნქციის გაცნობა",purchaseStep:null,series:null,boost:null}}
    })
    return {...schedule,posts}
  })
  assert.equal(await advancePostSchedule(run,render,state),null)
  state.outline=await advancePostSchedule(run,render,state)
  assert.deepEqual(state.outline!.posts.map(p=>p.dayOffset),[1,3,5])
  assert.ok(state.outline!.posts.every(p=>p.consideration!.boost.signal===base.signal && p.consideration!.boost.study===null))
  assert.deepEqual(state.outline!.posts.map(p=>p.visual.producer),["illustrator","video","photographer"])
  const screenplay={script:"სიტყვა",onScreenText:[],treatment:"რეალური კადრი",segments:[{action:"ერთი მოძრაობა",seconds:7,speech:"სიტყვა",soundCue:""}],titleTimes:[]}
  assert.ok(await advanceScreenplay(run,state,reason(call=>{assert.equal(call.step,"video_script_p2")
    assert.match(call.prompt,/three equal coauthors/)
    assert.match(call.prompt,/film editor joins at conception/)
    assert.doesNotMatch(JSON.stringify(call.input),/availableCredits|videoCredits|clientNotes|clipSeconds/)
    assert.ok(call.validate?.({...screenplay,segments:[]}).length)
    assert.ok(call.validate?.({...screenplay,segments:[{...screenplay.segments[0],seconds:16}]}).length)
    return screenplay})))
  assert.equal(await advanceScreenplay(run,state,reason(()=>{throw Error()})),false)
  await writePost(run,state,"p2",reason(call=>{
    const copy=copyFixture();copy.variants.length=1
    assert.deepEqual((call.input as {screenplay:unknown}).screenplay,screenplay)
    assert.ok(call.validate?.(copy).length)
    copy.variants[0]!.script=screenplay.script
    return copy
  }))
})

test("only a binary video pause changes the specialist's choices, with separate support for reels and video posts",()=>{
  for(const channel of ["facebook","instagram","linkedin"] as const){
    assert.ok(editorialFormats(channel,false,true).includes("video"))
    assert.equal(editorialFormats(channel,false,true).includes("reel"),channel!=="linkedin")
    assert.ok(!editorialFormats(channel,true,true).some(f=>["reel","video_story","video"].includes(f)))
  }
  assert.ok(validateChannelDecision(answer([{...base,producer:"video"}],"გაცნობა"),null).length)
  assert.ok(validateChannelDecision(answer([base],"გაცნობა"),0).length)
})

function twinProposals() {
  const state=emptyPosts()
  state.editorial={active:["facebook","instagram"],videoPaused:false,briefs:{creative:"",channels:{}},
    ideas:[{title:"სურათი",concept:"ერთი დეტალი",condition:null}],
    first:{facebook:answer([base],"FB"),instagram:answer([base],"IG")},
    opinion:{facebook:null,instagram:null},replies:{}}
  return state
}
const noAssignments={facebook:{mandatory:null,suggestion:null},instagram:{mandatory:null,suggestion:null}}

test("shared inspiration alone never forces an invitation or a second proposal",async()=>{
  const run=await completePlanningFixture(await planningFixture()), state=twinProposals()
  await advanceEditorial(run,state,()=>reason(call=>{
    assert.equal(call.step,"weekly_editor_coordinate")
    return noAssignments
  }),async()=>[])
  assert.deepEqual(state.editorial!.sourceOffers,[])
  assert.deepEqual(state.editorial!.assignment,noAssignments)
  await advanceEditorial(run,state,()=>reason(call=>{
    assert.equal(call.step,"weekly_editor_confirm")
    return {result:"ორივე არხზე განსხვავებული ფორმით ვმუშაობთ.",comparison:"ორივე ავტორმა დატოვა თავისი არჩევანი.",unresolved:null}
  }),async()=>[])
  assert.deepEqual(state.editorial!.replies,{})
})

test("an author can decline peer advice without rewriting or defending the original",async()=>{
  const run=await completePlanningFixture(await planningFixture()),state=twinProposals(),work=state.editorial!
  work.assignment=noAssignments
  work.opinion={facebook:"შეგვიძლია სხვა კადრით დავიწყოთ.",instagram:null}
  const before=structuredClone(work.first.facebook)
  await advanceEditorial(run,state,()=>reason(call=>{
    assert.equal(call.step,"channel_facebook_reply")
    return {revision:null}
  }),async()=>[])
  assert.deepEqual(work.replies.facebook,before)
  assert.ok(!work.replies.instagram)
})

test("a genuine unresolved mandate holds only affected work or the week if unmapped",()=>{
  for(const scoped of [true,false]) {
    const state=twinProposals()
    state.outline=scheduleFixture()
    state.outline.posts=state.outline.posts.slice(0,2)
    state.outline.posts[0]!.channels=[{channel:"facebook",reason:"FB"}]
    state.outline.posts[1]!.channels=[{channel:"instagram",reason:"IG"}]
    state.review={summary:"შემოწმდა",issues:[]}
    state.editorial!.confirmation={result:"მზადაა",comparison:"შედარება",unresolved:"შესასრულებელია მოთხოვნა.",affectedChannels:scoped?["instagram"]:[]}
    holdUnmetObligation(state)
    holdUnmetObligation(state)
    assert.deepEqual(state.review.issues.map(i=>i.postKey),[scoped?"p2":"week"])
  }
})

function impactBatch():PostsBatch {
  const payload=twinProposals()
  payload.studioReview=payload.studioReviewed=true
  payload.outline=scheduleFixture()
  for(const [i,post] of payload.outline.posts.entries()){
    // Creative IDs are stable through a schedule reorder. Two Facebook posts
    // must not inherit each other's individual obligations.
    post.creativeDirectionKey=["c3","c1","c2"][i]!
    const channel=i===1?"instagram":"facebook"
    post.channels=[{channel,reason:"ფორმატი"}]
    payload.copies["p"+(i+1)]={variants:copyFixture().variants.filter(v=>v.channel===channel)}
  }
  payload.review={summary:"შემოწმდა",issues:[]}
  payload.editorial!.confirmation={result:"მზადაა",comparison:"შედარება",unresolved:"დავალება დარჩა.",
    affectedChannels:["facebook"],impact:{scope:"placements",placements:["c2"]}}
  return {runId:"example",step:"ready",status:"ready",approvedAt:null,payload,leaseUntil:null,error:null,updatedAt:"2027-01-01T00:00:00Z"}
}

test("an additional assignment preserves real findings and lets unrelated drafts be signed",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const batch=impactBatch()
  batch.runId=run.id
  const {payload}=batch
  payload.editorial!.confirmation!.impact={scope:"additional",placements:[]}
  payload.review!.issues.push({postKey:"p1",severity:"blocking",message:"შეცდომა ტექსტში."},
    {postKey:"p2",severity:"advisory",message:"დამატებითი რჩევა."})
  const existing=structuredClone(payload.review!.issues)
  holdUnmetObligation(payload)
  holdUnmetObligation(payload)
  assert.deepEqual(payload.review!.issues,existing)
  const {receipts,summary}=textReview(run,batch,[],new Set())
  assert.deepEqual(summary.availableKeys,["p2","p3"])
  assert.deepEqual(summary.holds,{p1:"review"})
  const accepted=new Set(receipts.map(r=>r.revision))
  assert.deepEqual(textReview(run,batch,[],accepted).summary.approvedKeys,["p2","p3"])
})

test("placement obligations follow creative IDs in schedule order, leaving same-channel siblings independent",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const batch=impactBatch()
  batch.runId=run.id
  holdUnmetObligation(batch.payload)
  assert.deepEqual(batch.payload.review!.issues.map(i=>i.postKey),["p3"])
  assert.deepEqual(textReview(run,batch,[],new Set()).summary.availableKeys,["p1","p2"])
  const second=impactBatch().payload
  second.editorial!.confirmation!.impact={scope:"placements",placements:["c2","c3"]}
  holdUnmetObligation(second)
  holdUnmetObligation(second)
  assert.deepEqual(second.review!.issues.map(i=>i.postKey),["p1","p3"])
})

test("a whole-week mandate or an unresolved placement mapping falls back to one global blocker",()=>{
  for(const scenario of ["whole","missing","ambiguous","duplicate-id","wrong-channel","partial-coverage"]){
    const state=impactBatch().payload
    const confirmation=state.editorial!.confirmation!
    if(scenario==="whole")confirmation.impact={scope:"week",placements:[]}
    if(scenario==="missing")confirmation.impact={scope:"placements",placements:["c3","c9"]}
    if(scenario==="ambiguous")state.outline!.posts[0]!.creativeDirectionKey="c2"
    if(scenario==="duplicate-id")confirmation.impact={scope:"placements",placements:["c2","c2"]}
    if(scenario==="wrong-channel")confirmation.impact={scope:"placements",placements:["c1"]}
    if(scenario==="partial-coverage")confirmation.affectedChannels=["facebook","instagram"]
    holdUnmetObligation(state)
    holdUnmetObligation(state)
    assert.deepEqual(state.review!.issues,[{postKey:"week",severity:"blocking",message:confirmation.unresolved}],scenario)
  }
})

test("writer and reviewer receive the correct assigned audience and no other channel assignment",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.socialStrategy!.payload.proposal!.weeklyBrief={week:run.week,goal:"გაცნობა",audience:"საერთო ჯგუფი",byChannel:[{channel:"instagram",audience:"კონკრეტული ჯგუფი"}]}
  for(const channel of ["facebook","instagram"] as const) {
    const post=scheduleFixture().posts[0]!
    post.channels=[{channel,reason:"არჩევანი"}]
    for (const compile of [compilePostGenerationContext,compilePostEditorialContext]) {
      const context=compile(run,post)
      assert.equal(context.assignedAudience,channel==="instagram"?"კონკრეტული ჯგუფი":"საერთო ჯგუფი")
      if(channel==="facebook")assert.ok(!JSON.stringify(context).includes("კონკრეტული ჯგუფი"))
    }
  }
})

test("an explicit commercial commission applies only to its intended channel while earlier work informs both", async () => {
  const run=await completePlanningFixture(await planningFixture())
  run.payload.editorInstructions=["მხოლოდ Facebook-ზე მოამზადეთ შეთავაზება."]
  run.payload.priorWeeks=[{week:"2026-08-31",objective:"მიზანი",directions:["წინა კვირის ამბავი"],experiment:null}]
  const payload=emptyPosts()
  const request=reason(call=>{
    const sale=answer([{...base,ideaKey:null,purpose:"sale"}],"კონკრეტული შეთავაზება.")
    switch(call.step){
      case "weekly_editor_brief":
        return {creative:"",channels:{facebook:"შეთავაზება",instagram:""},
          ...(regularFeedPilot ? {orderedSales:{facebook:true,instagram:false}} : {})}
      case "creative_director":
        if (regularFeedPilot) assert.match(JSON.stringify(call.input),/წინა კვირის ამბავი/)
        return {ideas:[]}
      case "channel_facebook_first":
        assert.deepEqual(call.validate!(sale),[])
        return sale
      case "channel_instagram_first":
        if (regularFeedPilot) {
          assert.ok(call.validate!(sale).length)
          assert.match(JSON.stringify(call.input),/წინა კვირის ამბავი/)
        }
        return answer([{...base,ideaKey:null}],"საკუთარი ამბავი.")
      default: throw Error(call.step)
    }
  })
  for(let i=0;i<4;i++) await advanceEditorial(run,payload,()=>request,async()=>[])
  assert.equal(payload.editorial!.first.facebook!.posts[0]!.purpose,"sale")
  assert.equal(payload.editorial!.first.instagram!.posts[0]!.purpose,"interest")
})
