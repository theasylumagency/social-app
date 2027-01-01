import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { audienceLifetimeMs, readAudienceRequest } from "../src/application/team/audience-research"
import { adviseStrategy, type StrategyCouncil } from "../src/blueprints/social/strategy/council"
import { metaPostChoices, postInquiry, reassessAudience, type Inquiry } from "../src/blueprints/social/strategy/growth"
import type { PostOutline } from "../src/blueprints/social/weekly-planning/posts"
import { createBrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import type { AudienceEvidence } from "../src/infrastructure/meta/audience-research"
import { provider } from "./short-study-fixture"

const question="მიწის დამუშავება დავუკვეთო თუ მოტობლოკი ვიყიდო — რამდენად ვიწროვდება აუდიტორია ინტერესით?"
const inquiry:Inquiry={question,plan:{country:"GE",groups:[
  {mode:"broad",terms:[]},{mode:"any",terms:["Agricultural machinery"]},{mode:"all",terms:["Agricultural machinery","Cultivator"]},
]}}
const request={...inquiry,createdAt:new Date().toISOString(),id:randomUUID(),strategyId:randomUUID()}
const evidence:AudienceEvidence={country:"GE",ageMin:18,source:"Meta",checkedAt:new Date().toISOString(),
  metric:"monthly_active_people",placement:"unspecified",advantageAudienceRequested:false,
  searches:[{term:"Agricultural machinery",interests:["Agricultural machinery (industry)"],status:"matched"},
    {term:"Cultivator",interests:[],status:"not_found"}],
  estimates:inquiry.plan.groups.map((g,i)=>i===2?{...g,status:"unresolved"}:{...g,status:"ready",lower:10,upper:20})}
const audience="მცირე ნაკვეთის მფლობელი"
const review={recommendation:"ჯერ დავაკვირდეთ საუბარს.",measure:"რამდენმა ადამიანმა დაასახელა ფართობი და დაქირავების ფასი?",
  reconsiderIf:"გადავხედოთ არჩევანს, თუ საკმარისი საუბრის შემდეგ დაბრკოლება სხვა აღმოჩნდა."}
const advice={audience,byChannel:[{channel:"facebook",audience}],pathway:"საუბარი",milestones:"კვირა",
  trialSpend:"ცდა",goalSpend:"სრული",measurement:"ერთი ადამიანი ერთხელ"}
function mock(value:unknown){
  const calls:Parameters<typeof provider>[0]=[]
  const reason=createBrandReasoner(async()=>{}, {singleAttempt:true,apiKey:"offline",fetch:provider(calls,{
    independent_strategist:()=>({decision:"განვიხილოთ",basis:"საჭიროება",tradeoff:"დრო",reversibleTest:"კითხვა"}),
    growth_strategist:()=>value,independent_spend_review:()=>({weakPoint:"შეფასება",lowerCost:""}),
  })})
  return {reason,calls}
}
test("only growth requests a private comparison. The estimate and independent review remain usable without waiting",async()=>{
  const c:StrategyCouncil={}
  const {reason,calls}=mock({...advice,research:inquiry})
  const asks:Inquiry[]=[]
  assert.deepEqual(await adviseStrategy(reason,c,{},async()=>{},["facebook"],[],{propose:q=>asks.push(q)}),advice)
  assert.deepEqual(asks,[inquiry])
  assert.equal(calls.length,3)
  assert.doesNotMatch(JSON.stringify(c),/Cultivator/)
  assert.doesNotMatch(calls[2]!.input,/Cultivator/)
  assert.match(calls[1]!.instructions,/working width/i)
  assert.match(calls[1]!.instructions,/no mandatory organic/i)
})
test("a fresh observation reaches only growth and does not override the chosen audience",async()=>{
  const {reason,calls}=mock(advice)
  const c:StrategyCouncil={}
  await adviseStrategy(reason,c,{},async()=>{},["facebook"],[],{evidence})
  assert.deepEqual(c.growth,advice)
  assert.match(calls[1]!.input,/monthly_active_people/)
  for(const i of [0,2])assert.doesNotMatch(calls[i]!.input,/monthly_active_people/)
})
test("null and private questions do not gate a recommendation or cause an assistant request",async()=>{
  for(const research of [null,inquiry]){
    const {reason}=mock({...advice,research})
    const result=await adviseStrategy(reason,{},{},async()=>{},["facebook"],[question],{propose:()=>assert.fail()})
    assert.deepEqual(result,advice)
  }
})
test("read boundary rejects mismatched criteria, scope, hidden identifiers, invalid time, impossible numbers and broadening",()=>{
  const good={...request,evidence,review}
  assert.deepEqual(readAudienceRequest(good),good)
  for(const bad of [{...good,token:"secret"},{...good,question:"private@example.test"},{...request,review},
    {...request,createdAt:new Date(Date.now()-audienceLifetimeMs).toISOString()},
    ...[{country:"US"},{ageMin:13},{placement:"feed"},{advantageAudienceRequested:true},{credential:"secret"},
      {searches:evidence.searches.slice(0,1)},{estimates:evidence.estimates.slice().reverse()},
      ...[{mode:"any"},{lower:21},{upper:-1},{id:"secret"}].map(change=>({estimates:evidence.estimates.map((s,i)=>i?s:{...s,...change})})),
      {estimates:evidence.estimates.map((s,i)=>i===2?{...s,status:"ready",lower:0,upper:10}:s)},
    ].map(change=>({...good,evidence:{...evidence,...change}}))])assert.equal(readAudienceRequest(bad),null)
})
test("one comparative RODO question across the week, no extra request for skipped, organic-only or LinkedIn posts",async()=>{
  const post=(title:string,decision:"test"|"skip"|"observe",channel="facebook")=>({
    title,channels:[{channel}],brief:{job:audience,takeaway:title},
    consideration:{boost:{decision,reason:"დრო",signal:"საუბარი",study:decision==="test"?{question,audience,stopRule:"ვადა"}:null}},
  } as PostOutline)
  const {reason,calls}=mock({research:inquiry})
  const others=[post("ერთი სიმძლავრის ორი მოდელი","observe"),post("ზამთრის შემდეგ აღარ იქოქება","skip"),post("other","test","linkedin")]
  const ask=(posts:PostOutline[])=>postInquiry(reason,metaPostChoices(posts),"RODO","2027-01-04")
  assert.equal(await ask(others),null)
  assert.equal(calls.length,0)
  assert.deepEqual(await ask([post(question,"test"),...others]),inquiry)
  assert.equal(calls.length,1)
  assert.doesNotMatch(calls[0]!.input,/linkedin/)
  assert.match(calls[0]!.input,/ზამთრის/)
})
test("second opinion is advice only, without account, session, strategy or callback identifiers",async()=>{
  const {reason,calls}=mock(review)
  assert.deepEqual(await reassessAudience(reason,{...inquiry,evidence,objective:"საუბარი",audience}),review)
  assert.deepEqual(Object.keys(JSON.parse(calls[0]!.input)).sort(),["audience","evidence","objective","plan","question"])
})
