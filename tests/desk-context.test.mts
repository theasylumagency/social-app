import test from "node:test"
import assert from "node:assert/strict"
import { postCopySchema, validatePostCopy, type PostFormat } from "../src/blueprints/social/weekly-planning/posts"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { compilePostGenerationContext } from "../src/blueprints/social/weekly-planning/post-context"
import { createBrandReasoner, type BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { recheckModel } from "../src/infrastructure/models/runtime-policy"
import { planningSummary } from "../src/application/weekly-planning/desk-context"
import { writePost, advancePostReview } from "../src/application/weekly-planning/posts"
import { preparationTasks } from "../src/blueprints/social/ideas/preparation"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"

const formats:PostFormat[]=["image","text","story","carousel","video","reel","video_story"]
for (const format of formats) test("response schema matches chosen placement · "+format,()=>{
  const p=scheduleFixture().posts[0]!
  p.format=format
  p.channels=p.channels.slice(0,1)
  const panel=format==="carousel" || format==="story"
  p.visual.frames=panel?["front","back"]:["visual"]
  const schema=postCopySchema(p)
  const v={...copyFixture().variants[0]!,caption:format.endsWith("story")?"":"The caption",
    frames:panel?[{heading:"",body:"first"},{heading:"",body:"second"}]:[]}
  const valid={variants:[v]}
  assert.deepEqual(validateSchema(valid,schema),[])
  assert.deepEqual(validatePostCopy(valid,p),[])
  assert.ok(validateSchema({variants:[v,v]},schema).length)
  assert.ok(validateSchema({variants:[{...v,channel:"linkedin"}]},schema).length)
  assert.ok(validateSchema({variants:[{...v,frames:[{heading:"",body:"extra"}]}]},schema).length)
  if(format==="image")assert.ok(validateSchema({variants:[{...v,script:"invalid"}]},schema).length)
})

const price={id:"p1",name:"Tractor",sku:"XT-410",amount:"180",currency:"GEL",kind:"listed" as const}
const prices={capturedAt:"2026-01-01",status:"observed_only" as const,omitted:0,items:[price]}
test("the desk keeps referenced commercial examples, research stays intact",()=>{
  const input={prices:{...prices,items:[price,{...price,id:"p2",name:"another product"}]},
    buyerResearch:{decisions:[{buyer:"buyer",question:"q",priceIds:["p1"],offerKeys:["o1"],alternatives:[],value:"v",trust:"t",
      noPurchase:"n",timing:"time",priceReasoning:"full analysis",marketComparison:"full comparison",firstTest:"hypothesis",disconfirm:"no"}]},
    mandatory:"keep this"}
  const summary=planningSummary(input)
  assert.equal(summary.mandatory,input.mandatory)
  assert.doesNotMatch(JSON.stringify(summary),/another product|full analysis/)
  assert.match(JSON.stringify(summary),/XT-410/)
  assert.equal(input.prices.items.length,2)
})

function twoJobs(){
  const p=preparationFixture("test")
  p.creative!.mode="directed"
  p.creative!.input.prices=prices
  p.outline!.posts=p.outline!.posts.slice(0,2)
  p.ideaBank!.push(structuredClone(p.ideaBank![0]!))
  const d=p.creative!.directions[0]!
  p.creative!.directions=[d,structuredClone(d)]
  for(const [i,job] of p.outline!.posts.entries()){
    const key="c"+(i+1)
    job.channels=[job.channels[i]!]
    const ch=job.channels[0]!.channel
    job.directionKey="d1"
    job.creativeDirectionKey=key
    job.consideration={readerInterest:"x",purchaseStep:null,series:null,boost:{decision:"observe",reason:"x",signal:"ok",study:null}}
    const dir=p.creative!.directions[i]!
    dir.key=key
    dir.platforms=[ch]
    dir.commission={channel:ch,directionKey:"d1",purpose:"interest",reaction:"ask",signal:"ok"}
    const r=p.ideaBank![i]!
    r.id=p.creative!.id+"/"+key
    r.key=key
    r.components.product=null
    r.components.claims[0]!.type="technical"
    r.components.claims[0]!.text="XT-410 working width is 20 cm"
    p.copies["p"+(i+1)]!.variants=[copyFixture().variants[i]!]
  }
  return p
}
test("one same-day technical question has one owner, with no transfer of evidence",()=>{
  const work=twoJobs()
  const tasks=()=>preparationTasks(work,"2026-01-05","test","2026-01-01T05:00:00Z")
  assert.deepEqual(tasks().map(t=>[t.owner,...t.postKeys]),[["specialist","p1","p2"]])
  assert.equal(work.ideaBank![0]!.components.claims[0]!.evidence,null)
  work.outline!.posts[1]!.dayOffset++
  assert.equal(tasks().length,2)
  work.outline!.posts[1]!.dayOffset--
  work.creative!.input.prices={...prices,items:[price,{...price,name:"Ambiguous"}]}
  assert.equal(tasks().length,2)
  delete work.creative!.input.prices
  assert.equal(tasks().length,2)
})
test("directed copy and review exclude unrelated catalogues but keep local boundaries",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const p=twoJobs()
  for(const row of p.ideaBank!)row.brandId=run.brandId
  run.payload.basis.payload.prices=Array.from({length:120},(_,i)=>({...price,id:"p"+i,name:"UNRELATED_"+i,evidence:"hidden",url:"https://private.example",capturedAt:prices.capturedAt}))
  const full=compilePostGenerationContext(run,p.outline!.posts[0]!)
  const calls:BrandModelCall[]=[]
  const reason=async<T,>(call:BrandModelCall)=>{
    calls.push(call)
    if(call.step==="post_review")return {summary:"ok",posts:["p1","p2"].map(postKey=>({postKey,issues:[]}))} as T
    return p.copies.p1 as T
  }
  await writePost(run,p,"p1",reason)
  await advancePostReview(run,p,reason)
  assert.doesNotMatch(JSON.stringify(full),/UNRELATED_/)
  assert.equal(run.payload.basis.payload.prices.length,120)
  assert.equal(calls.length,2)
  for(const call of calls){
    const input=JSON.stringify(call.input)
    assert.doesNotMatch(input,/UNRELATED_|private.example/)
    assert.equal(input.match(/"brandKnowledge":/g)?.length,1)
    assert.match(input,/eligibleProof/)
    assert.match(input,/mustNotSay/)
    assert.match(input,/operatingRules/)
    assert.match(input,/copyFrameCount":0/)
  }
})
test("writer prefix is stable across drafts, notes stay in the variable untrusted message",async()=>{
  const bodies:string[]=[]
  const reason=createBrandReasoner(async()=>{}, {model:"gpt-6.3-astra",apiKey:"fixture",
    fetch:async(_url,init)=>{
      bodies.push(String(init?.body))
      return Response.json({output:[{content:[{type:"output_text",text:"{}"}]}]})
    }})
  for(const key of ["p1","p2"]) await reason({step:"post_writer_"+key,version:"writer",cacheWriterPrefix:true,
    schema:{type:"object",properties:{},required:[],additionalProperties:false},prompt:"write",
    input:{contentLanguage:"ka",communication:{},voice:{tone:"voice-text"},operatingRules:[],job:"private-"+key}})
  const [a,b]=bodies.map(s=>JSON.parse(s))
  assert.deepEqual(a.input.slice(0,2),b.input.slice(0,2))
  assert.equal(a.input[1].role,"user")
  assert.equal(a.input[1].content[0].prompt_cache_breakpoint.mode,"explicit")
  assert.doesNotMatch(JSON.stringify(a.input.slice(0,2)),/private-/)
  assert.doesNotMatch(JSON.stringify(a.input[0]),/voice-text/)
  assert.match(b.input[2].content,/private-p2/)
  assert.equal(a.store,false)
  assert.equal(a.text.format.name,b.text.format.name)
})
test("only owner-facing hold explanations use the summary model",()=>{
  const env={OPENAI_POST_WRITER_MODEL:"author",OPENAI_POST_REVIEW_MODEL:"reviewer"}
  assert.equal(recheckModel("post_review",env),"reviewer")
  assert.equal(recheckModel("post_writer_p1",env),"author")
  assert.equal(recheckModel("weekly_editor_followup",env),"gpt-6.2-sol")
})
