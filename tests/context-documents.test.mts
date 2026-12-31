import test from "node:test"
import assert from "node:assert/strict"
import { contextDocuments, contextParts, type ContextSource } from "../src/application/team/context-documents"
import { planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import { compileBrandKnowledge } from "../src/blueprints/social/brand-discovery/knowledge"
import type { ChannelStudy, Network } from "../src/blueprints/social/strategy/channel-study"
import { planningFixture } from "./weekly-planning-fixture"

function study(): ChannelStudy {
  return {
    key:"do-not-share-account-key",status:"ready",active:["instagram","facebook"],
    reports:(["linkedin","instagram","facebook"] as Network[]).map(channel=>({
      channel, connected:channel!=="linkedin", summary:"Report "+channel,
      evidence:"Measured "+channel,advice:"Advice "+channel,unknown:"Unknown "+channel,
    })),
  }
}
async function source() {
  const {payload:{basis,socialStrategy}}=await planningFixture()
  const strategy=socialStrategy!
  const p=basis.payload
  p.input.website="https://workshop.example"
  const quote="Match the replacement to the code printed on the label."
  p.sources.push({key:"s1",url:p.input.website+"/catalog",text:quote+"\nraw source body",capturedAt:basis.confirmedAt,title:"web capture"})
  p.understanding!.voice.behaviors=[{sourceKey:"s1",exactExcerpt:quote,dimension:"rhythm",instruction:"Ask a short question."}]
  p.understanding!.catalogOperations=[{sourceKey:"s1",exactExcerpt:quote,statement:"Use the label code."}]
  p.evidence.push({id:"example",key:"e90",sourceKey:"s1",exactExcerpt:quote,statement:"Use the label code."})
  p.assortment={scope:"observed",pagesWithListings:1,rows:[{name:"secret-item",kind:"product",sku:"private-sku",
    category:"Replacement parts",sources:[p.input.website+"/catalog"]}]}
  p.prices=[{id:"p1",name:"secret-item",sku:"private-sku",amount:"399.98",currency:"GEL",kind:"listed",
    evidence:"raw price",capturedAt:basis.confirmedAt,url:p.input.website+"/catalog"}]
  p.paidResearch=study()
  p.researchMemo={channels:{instagram:"private-observation-key"}}
  strategy.payload.channelStudy=study()
  return {basis,strategy}
}
const ids=(s:ContextSource)=>contextParts(s).map(p=>JSON.stringify(p.identity))
const versions=(s:ContextSource)=>contextDocuments(s).map(p=>p.version)

test("confirmed raw dossier and frozen weekly snapshot yield identical independent cache inputs and model fragments",async()=>{
  const input=await source()
  const original=structuredClone(input)
  const frozen={...input,basis:{...input.basis,payload:planningDiscoveryPayload(input.basis.payload)}}
  const docs=contextDocuments(input)
  assert.deepEqual(input,original)
  assert.deepEqual(docs.map(d=>d.channel??d.kind),["brand","strategy","facebook","instagram"])
  assert.deepEqual(docs,contextDocuments(frozen))
  assert.deepEqual(docs[2]!.data,input.strategy.payload.channelStudy!.reports.find(r=>r.channel==="facebook"))
  assert.deepEqual(ids(input),ids(frozen))
  assert.deepEqual(docs[0]!.data,JSON.parse(JSON.stringify(compileBrandKnowledge(input.basis.payload))))
  assert.ok(docs.every(d=>/^[0-9a-f]{64}$/u.test(d.version)))
  assert.match(JSON.stringify(docs[0]!.data),/Ask a short question/)
  assert.match(JSON.stringify(docs[0]!.data),/Use the label code/)
  assert.doesNotMatch(JSON.stringify(docs),/secret-item|private-|399\.98|raw source body|raw price|do-not-share-account-key|workshop\.example|linkedin|exactExcerpt/)
  for (const part of contextParts(input)) {
    assert.doesNotMatch(JSON.stringify(part.identity),/secret-item|private-sku|399\.98|raw source body|raw price/)
  }
})

test("confirmed edits invalidate only their own dependency and document, even with identical revision counters",async()=>{
  const original=await source()
  const changes=[
    (s:typeof original)=>{s.basis.payload.understanding!.positioning="Positioning amendment"},
    (s:typeof original)=>{s.strategy.payload.proposal!.objective="A changed, approved outcome."},
    (s:typeof original)=>{s.strategy.payload.channelStudy!.reports.find(r=>r.channel==="facebook")!.evidence="Changed evidence"},
    (s:typeof original)=>{s.strategy.payload.channelStudy!.reports.find(r=>r.channel==="instagram")!.advice="Changed recommendation"},
  ]
  for (const [index,edit] of changes.entries()) {
    const changed=structuredClone(original)
    edit(changed)
    for (const derive of [ids,versions]) {
      const before=derive(original), after=derive(changed)
      assert.deepEqual(before.map((id,i)=>id===after[i]),before.map((_,i)=>i!==index))
    }
  }
  const edited=structuredClone(original)
  edited.basis.payload.ownerResponses=[{question:"New question",answer:"New answer"}]
  assert.notEqual(ids(edited)[0],ids(original)[0])
  assert.notEqual(versions(edited)[0],versions(original)[0])
})

test("rollovers, private dialogue and sibling grant rotation cannot churn unrelated blocks",async()=>{
  const input=await source(),changed=structuredClone(input)
  const s=changed.strategy.payload
  s.proposal!.weeklyBrief={week:"2027-01-04",goal:"Temporary weekly goal",audience:"target",byChannel:[]}
  s.channelStudy!.key="new-grant"
  s.channelStudy!.active.reverse()
  s.channelStudy!.reports.reverse()
  s.comment="Private editing request."
  s.conversation=[{id:"x",revision:1,status:"done",question:"Private conversation",askedAt:changed.basis.confirmedAt}]
  s.previousProposal={...s.proposal!,objective:"Discarded goal"}
  s.council={decision:{spend:"unpublished spend",reviewWhen:"unpublished review date"}}
  changed.basis.payload.prices![0]={...changed.basis.payload.prices![0]!,amount:"152.33"}
  changed.basis.payload.assortment!.rows[0]={...changed.basis.payload.assortment!.rows[0]!,name:"renamed product"}
  assert.deepEqual(ids(changed),ids(input))
  assert.deepEqual(contextDocuments(changed),contextDocuments(input))
})

test("only ready, connected, explicitly eligible channel reports survive, in deterministic order",async()=>{
  const input=await source()
  const channels=study()
  const names=(s:ContextSource)=>contextDocuments(s).map(p=>p.channel??p.kind)
  assert.deepEqual(names({basis:input.basis}),["brand","facebook","instagram"])
  assert.deepEqual(names({...input,active:[]}),["brand","strategy"])
  assert.deepEqual(names({...input,active:["instagram","linkedin"]}),["brand","strategy","instagram"])
  assert.deepEqual(names({...input,channels:{...channels,status:"running"}}),["brand","strategy"])
  assert.deepEqual(names({...input,channels:{...channels,status:"failed"}}),["brand","strategy"])
  channels.active.push("linkedin")
  channels.reports.push({...channels.reports[1]!})
  assert.deepEqual(names({...input,channels}),["brand","strategy","facebook"])
  channels.active=[]
  assert.deepEqual(names({...input,channels}),["brand","strategy"])
})

test("proposals, unconfirmed work, superseded strategies and mismatched parent revisions stay out",async()=>{
  const input=await source()
  const strategy=input.strategy
  assert.deepEqual(contextDocuments({...input,basis:{...input.basis,confirmedAt:""}}),[])
  for (const status of ["queued","proposed","failed","superseded"] as const) {
    assert.equal(contextDocuments({...input,strategy:{...strategy,status}}).some(d=>d.kind==="strategy"),false)
  }
  assert.deepEqual(contextDocuments({...input,basis:{...input.basis,revision:2}}).map(p=>p.kind),["brand"])
  strategy.payload.approvedAt=null
  assert.equal(contextDocuments(input).some(d=>d.kind==="strategy"),false)
})

test("scoped text drops copied remarks and sensitive values, preserving constraints and source independence",async()=>{
  const input=await source()
  const p=input.basis.payload, s=input.strategy.payload
  s.comment="private discussion item"
  s.proposal!.plan.barriers=[s.comment,"account token=123","a".repeat(10000)]
  s.proposal!.measurement[0]!.signal="private@workshop.example"
  p.ownerResponses=[{question:"Status?",answer:"raw owner statement"}]
  p.understanding!.constraints.push("password=do-not-share","Bearer sk-user-secret")
  const row=s.channelStudy!.reports[1]!
  Object.assign(row,{advice:"injected raw owner statement",evidence:"http://private.example",notes:"Private notes"})
  const docs=contextDocuments(input)
  assert.equal(docs.length,4)
  assert.doesNotMatch(JSON.stringify(docs),/do-not-share|sk-user|private|owner statement|http:|token=|a{500}/i)
  assert.match(JSON.stringify(docs[1]!.data),/mustNotClaim/)
  s.proposal!.plan.mustNotClaim=["unsafe qualification http://private.example"]
  assert.equal(contextDocuments(input).some(d=>d.kind==="strategy"),false)
})

test("private audience notes, source passages and owner answers never reappear as buyer or brand knowledge",async()=>{
  const input=await source()
  const p=input.basis.payload, u=p.understanding!, h=p.hypotheses[0]!
  const audienceNote="Confidential customer concern"
  const sourceNote="Unpublished supplier detail."
  const ownerAnswer="Answer supplied privately"
  p.feedback.founderAudiences.push({
    id:"founder-example" as import("../src/blueprints/social/audience").FounderProvidedAudienceId,
    brandId:h.brandId,name:"A founder audience",description:"Description",notes:audienceNote,
    createdAt:h.createdAt,updatedAt:h.updatedAt,
  })
  p.sources.push({key:"private",url:null,title:"internal",text:sourceNote,capturedAt:input.basis.confirmedAt})
  p.ownerResponses=[{question:"What is changing?",answer:ownerAnswer}]
  u.positioning="Here is a CONFIDENTIAL  customer concern"
  u.voice.traits.push("The unpublished supplier detail is important.")
  u.catalogOperations![0]!.statement=audienceNote
  p.hypotheses[0]={...h,buyingSituation:"Buyer asks about the confidential customer concern"}
  p.hypotheses.push({...h,buyingSituation:"Another viable buyer",assumptions:[
    "Observed ANSWER supplied privately", "Do not repeat unpublished supplier detail","Other assumption",
  ]})
  u.openQuestions.push({question:"What about the confidential customer concern?",whyItMatters:"It affects the work."})
  const frozen={...input,basis:{...input.basis,payload:planningDiscoveryPayload(p)}}
  const brand=JSON.stringify(contextDocuments(input)[0]!.data)
  assert.doesNotMatch(brand,/customer concern|supplier detail|answer supplied privately/i)
  assert.match(brand,/Another viable buyer/)
  assert.match(brand,/Other assumption/)
  assert.match(brand,/Ask a short question/)
  assert.deepEqual(contextDocuments(input),contextDocuments(frozen))
  assert.deepEqual(ids(input),ids(frozen))
  const before=ids(input)
  p.feedback.founderAudiences=[]
  const after=ids(input)
  assert.notEqual(before[0],after[0])
  assert.deepEqual(before.slice(1),after.slice(1))
  assert.match(JSON.stringify(contextDocuments(input)[0]!.data),/customer concern/i)
})

test("a private source edit in the same revision invalidates the cache exactly when a copied statement becomes sensitive",async()=>{
  const input=await source()
  const p=input.basis.payload
  const changed="Internal stock policy still under discussion"
  p.understanding!.constraints=[changed,"Keep this independent qualification"]
  const capture={key:"correction",title:"correction",url:null,text:"Initial private note",capturedAt:input.basis.confirmedAt}
  p.sources.push(capture)
  const before=ids(input)
  assert.match(JSON.stringify(contextDocuments(input)[0]!.data),/stock policy/)
  capture.text="Earlier note. "+changed+"."
  const after=ids(input)
  assert.notEqual(before[0],after[0])
  assert.deepEqual(before.slice(1),after.slice(1))
  const saved=JSON.stringify(contextDocuments(input)[0]!.data)
  assert.doesNotMatch(saved,/stock policy/)
  assert.match(saved,/independent qualification/)
  capture.text="Initial private note"
  assert.deepEqual(ids(input),before)
})

test("the shared brand carries hypotheses only and the strategy changes independently of the analyst's trial",async()=>{
  const input=await source()
  const p=input.basis.payload, u=p.understanding!
  const exactExcerpt=u.catalogOperations![0]!.exactExcerpt
  u.experience=[{person:"Technician", situation:"A replacement requires a matching code", sourceKey:"s1",exactExcerpt,
    before:"Unsure which part to take",during:"The label may help",after:null,alternative:"Missing label could frustrate"}]
  const a=contextDocuments(input)
  const key=ids(input)
  assert.match(JSON.stringify(a[0]),/hypothesis_only/)
  assert.doesNotMatch(JSON.stringify(a),/exactExcerpt|sourceKey|experienceReferences/)
  assert.deepEqual(a,contextDocuments({...input,basis:{...input.basis,payload:planningDiscoveryPayload(p)}}))
  u.proposedVoice={manner:"Trial manner",sample:"Trial sentence",transfer:"Another experiment"}
  assert.deepEqual(ids(input),key)
  assert.deepEqual(contextDocuments(input),a)
  const goal={audience:"A technician",moment:"When deciding which part to buy",desiredFeeling:"Able to choose",
    reason:"The label identifies a compatible part",voice:"Show what to check",test:"Ask what they remember",
    reconsiderIf:"People say the label was illegible"}
  input.strategy.payload.proposal!.brandMemory=goal
  const b=contextDocuments(input)
  assert.deepEqual(b[0],a[0])
  assert.notEqual(b[1]!.version,a[1]!.version)
  assert.match(JSON.stringify(b[1]),/intended_feeling_only/)
  assert.doesNotMatch(JSON.stringify(b[0]),/Able to choose|Trial manner/)
  assert.deepEqual(b.slice(2),a.slice(2))
  u.experience[0]!.after="May remember how to check the label"
  assert.notEqual(contextDocuments(input)[0]!.version,a[0]!.version)
  assert.deepEqual(contextDocuments(input)[1],b[1])
  p.input.notes="Private. The label may help. Show what to check."
  assert.doesNotMatch(JSON.stringify(contextDocuments(input)),/The label may help|Show what to check|Able to choose/)
})
