import { test } from "node:test"
import assert from "node:assert/strict"
import { advanceAssessment, auditOmissions, exploreF1, freshF1, nextWave } from "../src/application/weekly-planning/f1"
import { completeSituations } from "../src/application/weekly-planning/creative"
import { createBrandReasoner, type BrandModelCall, type BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import type { SituationWork } from "../src/blueprints/social/creative/model"
import { emptyPosts, type PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { scheduleFixture } from "./weekly-posts-fixture"

const batch = (size: number): SituationWork => ({
  input: { business:"b", platforms:["facebook"], audiences:Array.from({length:size}, (_, i)=>({name:"Visitor", situation:"Visit "+i})) },
  results:{}, reflections:{},
})
const pitches = (i: number) => [0,1,2].map(n=>({idea:i+":"+n, anchor:"private detail", series:n ? null : "private scene"}))
const stub = (answer: (call: BrandModelCall)=>unknown): BrandReasoner => async <T,>(call: BrandModelCall) => answer(call) as T

test("F1 keeps the observer outside the shared cache and never loses a completed sibling", async () => {
  const work = batch(3)
  const calls: string[] = []
  const answers: unknown[] = [{observation:"one"},{observation:"three"},{observation:"two"},{ideas:pitches(0)},{ideas:pitches(1)}]
  const reason = createBrandReasoner(async ()=>{}, { model:"gpt-6.3-astra", apiKey:"unused",
    fetch: async (_,init) => {
      calls.push(String(init!.body))
      return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(answers.shift())}]}]})
    } })
  for (const i of [0,2,1,0,1]) {
    const result = await exploreF1(work,i,reason)
    if (typeof result === "string") work.reflections![i] = result
    else work.results[i] = result
    if (i === 2) assert.deepEqual(nextWave(work),[1])
  }
  assert.deepEqual(nextWave(work),[2])
  assert.throws(()=>completeSituations(work),/Incomplete/)
  const bodies = calls.map(c=>JSON.parse(c))
  assert.deepEqual(bodies.map(b=>b.max_output_tokens),[390,390,390,900,900])
  assert.deepEqual(bodies[3].input.slice(0,2),bodies[4].input.slice(0,2))
  assert.deepEqual(Object.keys(JSON.parse(bodies[4].input[2].content)),["optionalReflection","situation"])
  assert.equal(JSON.parse(bodies[4].input[2].content).optionalReflection,"two")
  await assert.rejects(()=>exploreF1(work,2,stub(()=>({ideas:pitches(2).map(p=>({...p,anchor:""}))}))),/MODEL_CONTRACT/)
  await assert.rejects(()=>exploreF1(work,2,stub(()=>({ideas:pitches(2).map(p=>({...p,idea:"same"}))}))),/MODEL_CONTRACT/)
})

test("F1 scores all 38 groups separately, locks both votes and accounts for each omitted joint favourite at both stages", async () => {
  const work = batch(38)
  for (let i=0; i<38; i++) {
    work.reflections![i] = "private observation"
    work.results[i] = pitches(i)
  }
  const creative = completeSituations(work)
  const f1 = freshF1()
  const receipts: string[] = []
  const vote = stub(call=>{
    receipts.push(call.step)
    assert.doesNotMatch(JSON.stringify(call.input),/private|Visit|human|commercial|reader|owner/)
    type Row = {key:string;idea:string}
    if (call.step === "idea_axes") {
      const {pitches} = call.input as {pitches:Row[]}
      assert.ok(pitches.length<=18)
      return {scores:pitches.map(({key})=>({key,human:1,commercial:5,anchor:null,strength:0,series:null}))}
    }
    return Object.fromEntries(Object.entries(call.input as Record<string,Row[]>).map(([group,rows])=>{
      assert.equal(rows.length,3)
      return [group,{key:rows.find(row=>row.idea.endsWith(":0"))!.key,reason:"sealed vote"}]
    }))
  })
  await assert.rejects(()=>advanceAssessment(f1,creative,stub(()=>({scores:[]}))),/MODEL_CONTRACT/)
  for (let i=0; i<12 && !f1.joint;i++) await advanceAssessment(f1,creative,vote)
  assert.deepEqual(receipts,[...Array(7).fill("idea_axes"),"jury_reader","jury_owner"])
  assert.equal(f1.scores.length,114)
  const favourites = Array.from({length:38},(_,i)=>"c"+(i*3+1))
  assert.deepEqual(new Set(f1.joint),new Set(favourites))
  const outline = scheduleFixture()
  outline.posts.forEach((p,i)=>{p.creativeDirectionKey = "c"+(i+1)})
  const payload:PostsPayload = {...emptyPosts(),creative,f1,outline,
    ideaShortlist:["c1","c2","c3","c4"].map(key=>({key,reason:"chosen"}))}
  const audit = stub(call=>{
    assert.doesNotMatch(JSON.stringify(call.input),/sealed vote/)
    const {unplaced,fixedChoice} = call.input as {unplaced:{key:string}[],fixedChoice:{key:string}[]}
    assert.ok(unplaced.length<=18)
    return {decisions:unplaced.map(({key})=>({key,preferred:fixedChoice[0]!.key,reason:"specific reason",action:"defer",revisit:"stock restored"}))}
  })
  await assert.rejects(()=>auditOmissions(payload,"plannerAudit",{},audit),/Missing locked plan/)
  for (const stage of ["strategyAudit","plannerAudit"] as const) {
    for (let i=0;i<3;i++) await auditOmissions(payload,stage,{},audit)
    const rows = f1[stage]!
    assert.deepEqual(new Set(rows.map(d=>d.key)),new Set(favourites.slice(stage==="strategyAudit"?2:1)))
    assert.ok(rows.every(d=>d.preferred===(stage==="strategyAudit"?"c1":"p1")))
    assert.equal(f1.pendingAudit,undefined)
    await auditOmissions(payload,stage,{},stub(()=>assert.fail("locked")))
  }
})
