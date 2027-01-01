import assert from "node:assert/strict"
import test from "node:test"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { StrategyCouncil } from "../src/blueprints/social/strategy/council"
import type { MarketAnswer } from "../src/blueprints/social/strategy/market-inquiry"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { growthDocument } from "../src/lib/brand/materials"
import { proposeDirectorRecommendation } from "../src/worker/social-strategy"
import { strategyProposal } from "./social-strategy-fixture"

const question = "რა გზით არჩევენ მყიდველები მოტობლოკის ნაწილს საქართველოში?"
const changeIf = "თუ მთავარი დაბრკოლება ზომის დადგენაა, თავსებადობის ახსნას ავირჩევ."
const note = "ახალ მარაგს თებერვალში ველით."
const url = "https://seller.example/spares"
const source = {url,observation:"მყიდველს შეუძლია დეტალი მოდელის კოდით მოძებნოს."}
const answer:MarketAnswer = {status:"inconclusive", sources:[source],
  assessment:"კოდი ძიების ერთ-ერთი საშუალებაა.",limits:"გაყიდვებზე გავლენა უცნობია."}
const priority = {marketKey:"m1",reason:"ტექნიკის შერჩევა სჯობს.",test:"შევაფასოთ მომართვები.",
  reconsiderIf:"გადავხედოთ, თუ ნაწილებზე გადაუდებელი მოთხოვნა ჩანს.",ownerQuestion:null}
const inquiry = {origin:"researcher",question,changeIf}
const alternative={...priority,marketKey:null,reason:"სხვადასხვა მიმართულებას აერთიანებს თავსებადობის საკითხი."}
const opening = {...strategyProposal(),brandMemory:null,spend:"ხარჯი უცნობია.", reviewWhen:"ახალი მონაცემების მიღებისას.",
  weeklyGoal:"მყიდველმა ზუსტად აღწეროს სამუშაოს პირობები.",marketPriority:priority}
const revised = {...opening,marketPriority:alternative,weeklyGoal:"მყიდველმა გაარკვიოს რომელი მონაცემით ამოიცნობს მისთვის შესაფერის ნაწილს."}
const initiative = {question,stakes:"ტექნიკის არჩევის წესი შეიძლება შეიცვალოს.",alternative:"შესაძლოა მიწოდების ვადა წყვეტდეს არჩევანს."}
const opinion = {decision:"არჩევანი",basis:"საჭიროება",tradeoff:"ვადა",reversibleTest:"კითხვა"}
function panel(): StrategyCouncil {
  return {asOf:"2027-01-01",brand:opinion,independent:opinion,challenges:{weakPoint:"წონა",lowerCost:"ვადა"},
    growth:{audience:"ფერმერები",byChannel:[{channel:"facebook",audience:"ფერმერები"}],
      pathway:"ინტერესი",milestones:"დაზუსტება",measurement:"კითხვები",trialSpend:"უცნობია",goalSpend:"უცნობია"}}
}
type Options = {
  council?:StrategyCouncil; request?:typeof inquiry | null; suggestion?:boolean; result?:MarketAnswer
  outage?: Error; closingError?: Error; failCheckpoint?: number
}
async function run(options:Options={}) {
  const council=options.council ?? panel()
  const req=options.request===undefined ? inquiry : options.request
  const calls:BrandModelCall[]=[], saves:StrategyCouncil[]=[]
  const reason: BrandReasoner=async <T,>(call:BrandModelCall) => {
    assert.equal(call.step,"social_strategy")
    calls.push(call)
    const closing=call.version==="strategic-director-inquiry-v1"
    const output=closing?revised:{...opening,inquiry:req}
    if(closing) {
      assert.ok(validateSchema({...output,inquiry},call.schema).length)
      assert.match(call.prompt,/competing explanation/)
      const data=call.input as {council:StrategyCouncil;followUp:{answer:MarketAnswer;request:typeof inquiry}}
      assert.deepEqual(data.followUp.answer,options.result??answer)
      assert.equal(data.followUp.request.changeIf,changeIf)
      assert.equal(data.council.investigation,undefined)
      if(options.closingError)throw options.closingError
    }
    assert.deepEqual(validateSchema(output,call.schema),[])
    assert.deepEqual(call.validate?.(output),[])
    return output as T
  }
  const publicReason:BrandReasoner=async <T,>(call:BrandModelCall) => {
    calls.push(call)
    assert.equal(call.step,"market_inquiry")
    assert.equal(saves[0]?.investigation?.stage,"pending")
    assert.deepEqual(Object.keys(call.input as object).sort(),["asOf","question"])
    assert.equal((call.input as {question:string}).question,question)
    for (const hidden of [note,changeIf,priority.reason,initiative.alternative]) assert.ok(!JSON.stringify(call).includes(hidden))
    if(options.outage)throw options.outage
    return call.ground!(options.result??answer,[url]) as T
  }
  const proposal=await proposeDirectorRecommendation(reason,{council,publicReason,sources:[],week:"2026-12-28",
    context:{marketReview:{markets:[{name:"ტექნიკა",key:"m1"}],initiative:options.suggestion===false?null:initiative}},
    ownerStatements:[note],checkpoint:async()=>{
      saves.push(structuredClone(council))
      if(saves.length===options.failCheckpoint)throw Error("MODEL_LOST_LEASE")
    }})
  return {proposal,council,saves,calls,document:growthDocument("Test",council,"proposed")!}
}

test("either colleague can initiate, a contrary or incomplete answer can lead to a cross-market outcome",async()=>{
  for (const origin of ["researcher","director"]) {
    const {proposal,council,saves,calls,document}=await run({request:{...inquiry,origin},suggestion:origin==="researcher"})
    assert.deepEqual(calls.map(c=>c.step),["social_strategy","market_inquiry","social_strategy"])
    assert.deepEqual(saves.map(c=>c.investigation?.stage),["pending","received"])
    assert.equal(council.investigation?.stage,"considered")
    assert.ok(!JSON.stringify(council.investigation).includes("weeklyGoal"))
    assert.deepEqual(council.decision?.marketPriority,alternative)
    assert.equal(proposal.weeklyBrief?.goal,revised.weeklyGoal)
    assert.ok(document.includes(url) && document.includes(answer.limits))
    assert.ok(!document.includes(changeIf))
    for(const hidden of ["inquiry","marketPriority",question,note,url])assert.ok(!JSON.stringify(proposal).includes(hidden))
  }
})

test("a suggestion can be declined without another model call, permission or checkpoint", async()=>{
  const {calls,council,proposal,saves}=await run({request:null})
  assert.equal(calls.length,1)
  assert.equal(saves.length,0)
  assert.equal(council.investigation,undefined)
  assert.equal(proposal.weeklyBrief?.goal,opening.weeklyGoal)
})

test("an unsafe optional question is withheld without rejecting the director's decision",async()=>{
  for (const q of [note,"user@example.org","რა ხდება m1 ბაზარზე?",changeIf]) {
    const r=await run({request:{...inquiry,question:q}})
    assert.equal(r.council.investigation?.stage,"withheld")
    assert.equal(r.calls.length,1)
    assert.deepEqual(r.council.decision?.marketPriority,priority)
    assert.ok(!r.document.includes(q))
  }
})

test("provider outage, unverifiable sources or failed rereading keep the usable opening", async()=>{
  for (const o of [{outage:Error("MODEL_HTTP_503")},{result:{...answer,sources:[]}},{closingError:Error("MODEL_INCOMPLETE")}]) {
    const r=await run(o)
    assert.equal(r.council.investigation?.stage,"unreviewed")
    assert.equal(r.proposal.weeklyBrief?.goal,opening.weeklyGoal)
    assert.equal(r.calls.length,o.closingError?3:2)
    assert.match(r.document,/საწყის/)
  }
})

test("a restart after dispatch never rebuys the search, only a saved answer is reassessed", async()=>{
  const {saves}=await run()
  const pending=await run({council:saves[0]!})
  assert.deepEqual(pending.calls,[])
  assert.equal(pending.proposal.weeklyBrief?.goal,opening.weeklyGoal)
  const received=await run({council:saves[1]!})
  assert.deepEqual(received.calls.map(c=>c.version),["strategic-director-inquiry-v1"])
  assert.equal(received.proposal.weeklyBrief?.goal,revised.weeklyGoal)
})

test("lost leases, accounting failures and unknown errors never become an inconclusive finding", async()=>{
  for(const failCheckpoint of [1,2])await assert.rejects(run({failCheckpoint}),/MODEL_LOST_LEASE/)
  for(const error of [Error("MODEL_LOST_LEASE"),Error("Strategy usage write failed"),Error("internal")]) {
    await assert.rejects(run({outage:error}),err=>err===error)
    await assert.rejects(run({closingError:error}),err=>err===error)
  }
})
