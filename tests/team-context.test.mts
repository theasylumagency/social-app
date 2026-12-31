import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createBrandReasoner, type BrandModelCall, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { prepareContext, contextAudience, type PreparedContext } from "../src/infrastructure/models/team-context"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"

async function sample() {
  const run=await planningFixture()
  const {basis,socialStrategy:strategy}=run.payload
  strategy!.payload.channelStudy={status:"ready",key:"non-public-token",active:["facebook","instagram"],
    reports:(["facebook","instagram","linkedin"] as const).map(channel=>({channel,connected:channel!=="linkedin",
      summary:"live-"+channel, evidence:"entry-"+channel, advice:"advice-"+channel, unknown:"unknown-"+channel}))}
  return prepareContext(run.ownerId,run.brandId,{basis,strategy})
}
function call(step:string,input:unknown={},field="ok"):BrandModelCall {
  return {step,version:step+"-v1",prompt:"role-"+step,input,schema:{
    type:"object",additionalProperties:false,required:[field],properties:{[field]:{type:"string"}},
  }}
}
const success=(output:unknown={ok:"yes"})=>Response.json({status:"completed",output:[{type:"message",
  content:[{type:"output_text",text:JSON.stringify(output)}]}],usage:{input_tokens:2000,output_tokens:5}})
function harness(teamContext:PreparedContext | (()=>Promise<PreparedContext>),model="gpt-6.2-astra",results:Response[]=[]) {
  const runs:BrandModelRun[]=[]
  const bodies:ReturnType<typeof JSON.parse>[]=[]
  const reason=createBrandReasoner(async row=>{runs.push(row)},{
    apiKey:"test-only",model,teamContext,fetch:async(_,init)=>{
      bodies.push(JSON.parse(String(init?.body)))
      return results.shift()??success()
    },
  })
  return {runs,bodies,reason}
}

test("different contracts start with identical brand, approved strategy and channel blocks and never invent reported hits",async()=>{
  const scope=await sample()
  const brandKnowledge=JSON.parse(scope.parts[0]!.content)
  const {reason,bodies,runs}=harness(scope,undefined,[success(),success({result:"done"})])
  await reason(call("weekly_strategy",{brandKnowledge,comment:"private correction"}))
  await reason(call("weekly_editor_brief",{topic:"draft"},"result"))
  const [a,b]=bodies
  assert.deepEqual(a.input.slice(0,4),b.input.slice(0,4))
  assert.equal(a.prompt_cache_key,b.prompt_cache_key)
  assert.match(a.prompt_cache_key,/^unda-[0-9a-f]{48}$/u)
  assert.equal(a.store,false)
  assert.deepEqual(a.prompt_cache_options,{mode:"explicit"})
  assert.deepEqual(a.text,{format:{type:"text"},verbosity:"low"})
  assert.equal(a.input[4].type,"configuration_update")
  assert.equal(a.input[4].text.format.name,"brand_weekly_strategy")
  assert.deepEqual(b.input[4].text.format.schema.required,["result"])
  assert.match(a.input[5].content,/role-weekly_strategy/)
  assert.deepEqual(JSON.parse(a.input[6].content),{comment:"private correction"})
  assert.doesNotMatch(JSON.stringify(a.input.slice(0,4)),/private correction|role-weekly|non-public-token|live-linkedin/)
  assert.notEqual(runs[0]!.inputHash,runs[1]!.inputHash)
  assert.deepEqual(runs[1]!.usage,{input_tokens:2000,output_tokens:5})
})

test("only the assigned account reaches each author and scoped editor, with up to four writes",async()=>{
  const {reason,bodies}=harness(await sample())
  const writer={...call("post_writer_p2",{task:{channels:["facebook"]},voice:"voice",communication:"style",
    contentLanguage:"ka",operatingRules:[],previousDraft:"private draft",repairInstructions:["private edit"]}),cacheWriterPrefix:true}
  await reason(writer)
  await reason(call("weekly_editor_dialogue",{placements:[{channel:["instagram"]}]}))
  await reason(call("channel_facebook_first",{channel:"facebook"}))
  await reason(call("channel_instagram_reply",{channel:"facebook"}))
  await reason(call("contextual_notes",{message:"private note"}))
  const [a,b,c,d,e]=bodies
  assert.equal(JSON.stringify(a).match(/prompt_cache_breakpoint/g)?.length,4)
  assert.match(JSON.stringify(a),/live-facebook/)
  assert.doesNotMatch(JSON.stringify(a),/live-instagram|live-linkedin/)
  assert.doesNotMatch(JSON.stringify(a.input.slice(0,5)),/private draft|private edit/)
  assert.match(a.input.at(-1).content,/private edit/)
  assert.match(JSON.stringify(b),/live-instagram/)
  assert.doesNotMatch(JSON.stringify(b),/live-facebook/)
  assert.match(JSON.stringify(c),/live-facebook/)
  assert.doesNotMatch(JSON.stringify(c),/live-instagram/)
  assert.doesNotMatch(JSON.stringify(d),/live-facebook|live-instagram/)
  assert.doesNotMatch(JSON.stringify(e),/approvedStrategy|live-facebook|live-instagram/)
})

test("independent council and account research never receive a filtered budget or previous direction via a cache hit",async()=>{
  const context=await sample()
  for(const item of context.parts) item.content=JSON.stringify({...JSON.parse(item.content),extra:"Advertising budget is private",
    previousProposal:"private decision"})
  const {reason,bodies}=harness(context)
  for(const step of ["brand_strategist","independent_strategist","growth_strategist","channel_research_facebook"])
    await reason(call(step,{facts:{week:"current"}}))
  assert.doesNotMatch(JSON.stringify(bodies),/private decision|Advertising budget|approvedStrategy/)
  assert.doesNotMatch(JSON.stringify(bodies.at(-1)),/live-instagram|live-facebook/)
  assert.match(JSON.stringify(bodies[1]),/live-facebook/)
})

test("excluded tasks and old models do not load the cache, 5.6 keeps its top-level schema",async()=>{
  const scope=await sample()
  let reads=0
  const load=async()=>{reads++;return scope}
  const {reason,bodies}=harness(load)
  for(const step of ["material_review","shared_assistant","post_editorial","creative_exploration","understanding","weekly_editor_check"])
    await reason(call(step))
  assert.equal(contextAudience({...call("social_strategy"),search:{maxCalls:1}}),undefined)
  assert.equal(contextAudience({...call("creative_director"),version:"team-pair-director-v1"}),undefined)
  assert.equal(contextAudience({...call("weekly_editor_dialogue"),version:"weekly-editor-material-v1"}),undefined)
  assert.ok(bodies.every(b=>!b.prompt_cache_options))
  const legacy=harness(load,"gpt-5.5")
  await legacy.reason(call("weekly_strategy"))
  assert.equal(reads,0)
  assert.equal(typeof legacy.bodies[0].input,"string")
  const earlier=harness(load,"gpt-5.6-terra")
  await earlier.reason(call("weekly_strategy"))
  assert.equal(reads,1)
  assert.equal(earlier.bodies[0].text.format.type,"json_schema")
  assert.doesNotMatch(JSON.stringify(earlier.bodies[0]),/configuration_update/)
})

test("unsupported writer breakpoints fall back once to the complete original job, only billing a completed call",async()=>{
  const {reason,bodies,runs}=harness(await sample(),undefined,[new Response("unknown prompt_cache_breakpoint",{status:422}),success()])
  const input={task:{channels:["facebook"]},voice:"sample",communication:"style",operatingRules:[],contentLanguage:"ka",brandKnowledge:{summary:"brief"}}
  await reason({...call("post_writer_p1",input),cacheWriterPrefix:true})
  assert.equal(bodies.length,2)
  assert.equal(bodies[1].prompt_cache_options,undefined)
  assert.equal(bodies[1].text.format.name,"brand_post_writer")
  assert.deepEqual(JSON.parse(bodies[1].input),input)
  assert.equal(runs.length,1)
  assert.equal(runs[0]!.inputHash,createHash("sha256").update(JSON.stringify(input)).digest("hex"))
})

test("a repair retains the original task and cache boundaries, never sharing its invalid answer",async()=>{
  const {reason,bodies,runs}=harness(await sample(),undefined,[success({wrong:"private attempt"}),success()])
  await reason(call("weekly_editor_brief",{task:"preserve this job"}))
  assert.equal(runs.length,2)
  assert.deepEqual(bodies[0].input,bodies[1].input.slice(0,-1))
  assert.doesNotMatch(JSON.stringify(bodies[0]),/private attempt/)
  assert.match(bodies[1].input.at(-1).content,/private attempt/)
  assert.equal(runs[0]!.inputHash,runs[1]!.inputHash)
})

test("weekly changes follow the shared boundary, repeated fields disappear and job exceptions survive",async()=>{
  const context=await sample()
  const approved=JSON.parse(context.parts.find(p=>p.slot==="strategy")!.content)
  const {reason,bodies}=harness({...context,siteReview:{changed:["needs recheck"]}})
  await reason(call("weekly_strategy",{brandKnowledge:{use:"internal_guidance_only",summary:"removed by privacy filter"},
    strategy:{objective:approved.objective,plan:{mustNotClaim:approved.mustNotClaim,journey:"this week only"}}}))
  const shared=bodies[0].input.slice(0,4)
  assert.doesNotMatch(JSON.stringify(shared),/this week only|needs recheck/)
  const job=JSON.parse(bodies[0].input.at(-1).content)
  assert.deepEqual(job,{siteReview:{changed:["needs recheck"]},strategy:{plan:{journey:"this week only"}}})
  assert.doesNotMatch(JSON.stringify(bodies),/removed by privacy filter/)
})

test("a ready week is drafting guidance, combining with voice without a fifth provider write",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const {ownerId,brandId,payload:{basis,socialStrategy:strategy}}=run
  const source={basis,strategy,weekly:run}
  await assert.rejects(prepareContext(ownerId,brandId,{...source,weekly:{...run,brandId:"other"}}),/scope mismatch/)
  strategy!.payload.channelStudy={status:"ready",key:"eligible",active:["facebook"],reports:[
    {channel:"facebook",connected:true,summary:"live-facebook",advice:"advice",evidence:"observations",unknown:"unknown"},
  ]}
  const prepared=await prepareContext(ownerId,brandId,source)
  const {reason,bodies}=harness(prepared)
  await reason({...call("post_writer_p1",{voice:"writer",communication:"style",contentLanguage:"ka",operatingRules:[],
    task:{channels:["facebook"]}}),cacheWriterPrefix:true})
  const body=JSON.stringify(bodies[0])
  assert.equal(body.match(/prompt_cache_breakpoint/g)?.length,4)
  assert.match(body,/drafting_only/)
  assert.match(body,/live-facebook/)
  assert.match(body,/weeklyPlan/)
  await reason(call("weekly_strategy"))
  assert.doesNotMatch(JSON.stringify(bodies[1]),/weeklyPlan/)
})

test("only a matching approved association guides weekly writing, even without provider caching",async()=>{
  const {postJob}=await import("../src/blueprints/social/weekly-planning/post-context")
  const {compilePlanningContext}=await import("../src/application/weekly-planning/advance")
  const {scheduleFixture}=await import("./weekly-posts-fixture")
  const run=await completePlanningFixture(await planningFixture())
  const {basis,socialStrategy:strategy}=run.payload
  const proposal=strategy!.payload.proposal!
  const memory={audience:"Parts buyer",moment:"Before paying",desiredFeeling:"Quiet confidence",reason:"A code may narrow the choice",
    voice:"Explain the check",test:"Listen to unaided recall",reconsiderIf:"The buyer remembers a delay instead"}
  const author=()=>postJob(run,scheduleFixture().posts[0]!)
  assert.equal(author().brandMemory,undefined)
  proposal.brandMemory=memory
  const job=author()
  assert.equal(job.brandMemory?.use,"intended_feeling_only")
  assert.deepEqual(job.eligibleProof,[])
  assert.equal(compilePlanningContext(run).socialStrategy?.brandMemory?.voice,memory.voice)
  const {reason,bodies}=harness(await prepareContext(run.ownerId,run.brandId,{basis,strategy}))
  await reason(call("post_writer_p1",job))
  const blocks=JSON.stringify(bodies[0].input)
  assert.equal(blocks.split(memory.desiredFeeling).length,2)
  assert.match(blocks,/intended_feeling_only/)
  assert.doesNotMatch(JSON.stringify(job.publicFacts),/Quiet confidence/)
  const original=structuredClone(strategy!)
  for(const mutate of [
    ()=>{strategy!.status="proposed"},
    ()=>{strategy!.ownerId="someone else"},
    ()=>{strategy!.brandId="another brand"},
    ()=>{strategy!.payload.approvedAt=null},
    ()=>{strategy!.payload.basis.revision++},
    ()=>{strategy!.payload.comment=memory.voice},
    ()=>{strategy!.payload.proposal!.brandMemory!.reason="Send to me@example.org"},
  ]) {
    Object.assign(strategy!,structuredClone(original))
    mutate()
    assert.equal(author().brandMemory,undefined)
    assert.equal(compilePlanningContext(run).socialStrategy?.brandMemory,undefined)
  }
})
