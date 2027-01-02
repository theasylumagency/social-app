import assert from "node:assert/strict"
import test,{type TestContext} from "node:test"
import {provider} from "./short-study-fixture"
import {strategyProposal} from "./social-strategy-fixture"
import {IDEA_CHECKS} from "../src/blueprints/social/ideas/review"
import type {PoolClient} from "pg"
import {replayWeek,replayHtml,type ReplayState} from "../src/experiments/weekly-replay.mjs"
import {channelKey} from "../src/infrastructure/postgres/channel-study"
import {planningFixture} from "./weekly-planning-fixture"
import {copyFixture,scheduleFixture} from "./weekly-posts-fixture"

const scope={site:"example.ge",week:"2026-09-07"}
test("ambiguous, unfinished, unowned, and note-free replays stop before any paid calls",async()=>{
  for(const rows of [[],[{},{}],[{notes:[]}],[{notes:[{source:"director",statement:"old idea"}]}]]){
    const sql:string[]=[]
    const client={async query(text:string,params?:string[]){
      sql.push(text)
      if(text.startsWith("SELECT")){
        assert.deepEqual(params,[scope.site,scope.week])
        assert.match(text,/owner_user_id=r.owner_user_id/)
        assert.match(text,/kind='studio-order'/)
        assert.match(text,/IN \('done','partial'\)/)
        assert.doesNotMatch(text,/weekly_post_batches|previousProposal|previousVersion|directorBrief|priorWeeks|weekly_post_assets|access_token/)
      }
      return {rows}
    }} as unknown as PoolClient
    await assert.rejects(replayWeek(client,{...scope,save:async()=>assert.fail()}),/matching completed order|original owner/)
    assert.match(sql[0]!,/READ ONLY/)
    assert.equal(sql.length,3)
    assert.equal(sql.at(-1),"ROLLBACK")
  }
})

async function fixture(t:TestContext){
  const mode=process.env.BILLING_MODE
  t.after(()=>{if(mode===undefined)delete process.env.BILLING_MODE;else process.env.BILLING_MODE=mode})
  process.env.BILLING_MODE="flitt-sandbox"
  const {payload:{basis,plannedOn}}=await planningFixture()
  const accounts=[{channel:"facebook",provider:"test",account:"private-provider-id",id:"page"}]
  const studyKey=channelKey(basis,accounts)
  const row={ownerId:"secret-owner-id",runId:"secret-run-id",brandId:"secret-brand-id",name:"A&B <script>",
    plannedOn,basis,studyKey,sources:[],notes:[{source:"owner",statement:"private-clarification",receivedAt:"2026-09-06"}]}
  let committed=false
  const client={async query(text:string){
    if(text==="COMMIT")committed=true
    assert.match(text.trim(),/^(?:SELECT |WITH owned|BEGIN |COMMIT|ROLLBACK)/)
    if(text.includes("weekly_planning_runs"))return {rows:[row]}
    if(text.includes("billing_access"))return {rows:[{name:row.name}]}
    if(text.includes("brand_dossiers"))return {rows:[{session_id:basis.sessionId,revision:basis.revision,confirmed_at:new Date(basis.confirmedAt),payload:basis.payload}]}
    if(text.includes("WITH owned"))return {rows:accounts}
    if(text.includes("brand_discovery_events"))return {rows:[{payload:{key:studyKey,status:"ready",reports:[],token:"secret-lease"}}]}
    return {rows:[]}
  }} as unknown as PoolClient
  return {client,row,committed:()=>committed}
}

test("connection and week fence protects a private checkpoint and its Georgian report",async t=>{
  const {client,row,committed}=await fixture(t)
  let checkpoint!:ReplayState
  const save=async(s:ReplayState)=>{checkpoint=s;throw Error("stop before model")}
  await assert.rejects(replayWeek(client,{...scope,save}),/stop before model/)
  assert.ok(committed())
  assert.deepEqual(checkpoint.active,["facebook"])
  assert.equal(checkpoint.ownerNotes,1)
  assert.equal(checkpoint.plannedOn,row.plannedOn)
  assert.doesNotMatch(JSON.stringify(checkpoint),/private-provider-id|private-clarification|secret-lease/)
  assert.doesNotMatch(replayHtml(checkpoint),/<script>|secret-/)
  assert.match(replayHtml(checkpoint),/A&amp;B &lt;script&gt;/)
  await assert.rejects(replayWeek(client,{...scope,resume:{...checkpoint,ownerId:"other"},save}),/checkpoint mismatch/)
  checkpoint.posts.outline=scheduleFixture()
  checkpoint.posts.copies.p1=copyFixture()
  checkpoint.posts.editorial={active:["facebook"],first:{},replies:{},videoPaused:false,briefs:{creative:"private-brief",channels:{}},
    scripts:{p1:{script:"ტესტი",onScreenText:["წარწერა"],titleTimes:[{start:2,end:7}],treatment:"კადრი",
      segments:[{action:"პირველი",seconds:15,speech:"ტესტი"},{action:"მეორე",seconds:8,speech:""}]}}}
  assert.match(replayHtml(checkpoint),/არ ემთხვევა მონტაჟს/)
  for(const v of checkpoint.posts.copies.p1.variants) {
    v.script="ტესტი"
    v.onScreenText=["წარწერა"]
  }
  const html=replayHtml(checkpoint)
  assert.match(html,/15–23 წმ · მეორე/)
  assert.match(html,/2–7 წმ · წარწერა/)
  assert.match(html,/რა ჩანს ფოტოზე/)
  assert.doesNotMatch(html,/private-brief|secret-/)
  checkpoint.stage="done"
  assert.deepEqual(await replayWeek(client,{...scope,resume:checkpoint,save}),checkpoint)
  row.notes[0]!.statement="changed"
  await assert.rejects(replayWeek(client,{...scope,resume:checkpoint,save}),/checkpoint mismatch/)
})

test("offline strategy through one film quote resumes after interruption without repeating decisions",async t=>{
  const {client}=await fixture(t)
  const key=process.env.OPENAI_API_KEY,original=globalThis.fetch
  t.after(()=>{
    globalThis.fetch=original
    if(key===undefined)delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY=key
  })
  const calls:Parameters<typeof provider>[0]=[]
  const opinion={decision:"ერთი ამოცანა",basis:"ბრენდი",tradeoff:"არჩევანი",reversibleTest:"ტესტი"}
  const proposal=strategyProposal()
  proposal.channels.length=proposal.reconnaissance.length=1
  proposal.channels[0]!.action="continue"
  const goal="მფლობელს ესმოდეს, რა სარგებლობა მოაქვს ნივთის შეფასებას."
  const clip={treatment:"ერთი კადრი",script:"სიტყვა",onScreenText:[],titleTimes:[],
    segments:[{action:"ამოძრავდა",seconds:15,speech:"სიტყვა",soundCue:""},{action:"გაჩერდა",seconds:8,speech:"",soundCue:"ხრაშუნი"}]}
  const copy=copyFixture()
  copy.variants.length=1
  copy.variants[0]!.script=clip.script
  const schedule=scheduleFixture()
  schedule.posts.length=1
  const post=schedule.posts[0]!
  post.channels.length=1
  post.visual={kind:"video",source:"illustrative",description:"ერთი მოძრაობა",frames:["ნივთი"],aspectRatio:"9:16"}
  Object.assign(post,{format:"reel",dayOffset:3,creativeDirectionKey:"c1",
    consideration:{readerInterest:"დაკვირვება",purchaseStep:null,series:null,boost:{decision:"observe",signal:"კითხვა",study:null,reason:"ინტერესი"}}})
  process.env.OPENAI_API_KEY="offline"
  globalThis.fetch=provider(calls,{
    brand_strategist:()=>({...opinion,brandMemory:null}),independent_strategist:()=>opinion,
    growth_strategist:()=>({audience:"მფლობელი",byChannel:[{channel:"facebook",audience:"მფლობელი"}],
      pathway:"გზა",milestones:"კვირა",trialSpend:"უცნობია",goalSpend:"უცნობია",measurement:"კითხვა"}),
    independent_spend_review:()=>({weakPoint:"რისკი",lowerCost:"არჩევანი"}),
    social_strategy:()=>({...proposal,brandMemory:null,weeklyGoal:goal,spend:"უცნობია",reviewWhen:"კვირის ბოლოს."}),
    weekly_strategy:()=>({focus:{primaryAudienceKey:"a1",secondaryAudienceKeys:[],rationale:"მფლობელს სჭირდება შეფასება."}}),
    creative_director:()=>({ideas:[]}),
    channel_facebook_first:()=>({role:"დაკვირვება",reason:"საჭიროა",posts:[{directionKey:"d1",concept:"ნივთის მოძრაობა ახლოდან.",format:"reel",
      purpose:"interest",signal:"კითხვა",reaction:"დააკვირდეს",date:"2026-09-10",producer:"video",ideaKey:null,share:null,visualPreview:"ჩანს ნივთი."}]}),
    director_discussion:()=>({facebook:null}),weekly_editor_coordinate:()=>({facebook:{mandatory:null,suggestion:null}}),
    weekly_editor_confirm:()=>({result:"ერთი რილსი.",comparison:"ერთ არხზე.",unresolved:null,impact:null,affectedChannels:[],lead:"ერთი ამბავი."}),
    concept_check:()=>({checks:IDEA_CHECKS,claims:[],findings:[]}),
    post_schedule:()=>({...schedule,posts:[{...post,consideration:{...post.consideration,boost:null}}]}),video_script_p1:()=>clip,post_writer_p1:()=>copy,post_writer:()=>copy,
    post_review:()=>({summary:"შემოწმებულია.",posts:[{postKey:"p1",issues:[]}]}),
  })
  let checkpoint!:ReplayState
  await assert.rejects(replayWeek(client,{...scope,save:async s=>{
    checkpoint=s
    if(s.stage==="weekly")throw Error("simulate interruption")
  }}),/simulate interruption/)
  const result=await replayWeek(client,{...scope,resume:JSON.parse(JSON.stringify(checkpoint)),save:async s=>{ checkpoint=s }})
  const seq=result.usage.map(u=>u.step)
  assert.equal(seq.filter(s=>s==="social_strategy").length,1)
  assert.equal(seq.at(-1),"post_review")
  assert.equal(result.stage,"done")
  assert.match(replayHtml(result),/ხმა · ხრაშუნი/)
  assert.equal(result.weekly?.objective?.objective,goal)
  assert.equal(result.posts.copies.p1?.variants[0]?.script,"სიტყვა")
  assert.equal(result.usage.length,calls.length)
  assert.equal(result.usage[0]!.usage.input_tokens,1000)
  assert.match(calls[0]!.input,/private-clarification/)
  assert.doesNotMatch(JSON.stringify(calls.slice(5)),/private-clarification/)
  assert.deepEqual(result.quote?.lines.map(item=>item.credits),[46,1])
  assert.equal(result.quote?.total,47) // 23 seconds plus one new opening reference still
  // Simulate a draft that completed the first correction but missed its paid
  // editor assignment. The strategy and accepted work must never be restarted.
  const saved=structuredClone(result)
  saved.posts.review!.issues=[{postKey:"p1",severity:"blocking",message:"გადასამოწმებელია ვიდეო."}]
  const past=calls.length
  let interrupted!:ReplayState
  await assert.rejects(replayWeek(client,{...scope,resume:saved,save:async s=>{
    interrupted=s
    if(s.stage==="followup")throw Error("break before recheck")
  }}),/break before recheck/)
  assert.equal(interrupted.stage,"followup")
  assert.equal(interrupted.quote,undefined)
  assert.equal(calls.length,past)
  assert.equal(interrupted.posts.copies.p1?.variants[0]?.script,"სიტყვა")
  const after=await replayWeek(client,{...scope,resume:interrupted,save:async()=>{}})
  assert.deepEqual(after.followup?.keys,["p1"])
  assert.deepEqual(after.proposal,result.proposal)
  assert.equal(after.stage,"done")
  const done=calls.length
  assert.ok(done>past)
  const repeated=await replayWeek(client,{...scope,resume:after,save:async()=>assert.fail()})
  assert.deepEqual(repeated,after)
  assert.equal(calls.length,done)
})
