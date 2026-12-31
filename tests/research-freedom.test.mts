import test from "node:test"
import assert from "node:assert/strict"
import type { Pool } from "pg"
import { understanding } from "./brand-discovery-fixture"
import { independentFacts, adviseStrategy, type StrategyCouncil } from "../src/blueprints/social/strategy/council"
import { compileBrandVoice } from "../src/blueprints/social/brand-voice"
import { emptyDiscovery, publicDiscoveryPayload, planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import { directPresentation } from "../src/blueprints/social/brand-discovery/presentation"
import { BUSINESS_UNDERSTANDING_SCHEMA } from "../src/blueprints/social/brand-discovery/schemas"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { reviewMaterial } from "../src/infrastructure/web/review-material"
import { consentVersion } from "../src/lib/brand/material-review"

const phrase = "საკუთარი ხელით აწყობ? მოგიყვებით, როგორ."
const capturedAt = "2026-12-31T07:00:00Z"
function study() {
  const p = emptyDiscovery({website:"https://example.test",notes:"",language:"ka"})
  p.sources = [{key:"s1",url:"https://example.test/",title:"Workshop",text:phrase+" EXCLUDED",capturedAt}]
  const citation={sourceKey:"s1",exactExcerpt:phrase}
  p.understanding = structuredClone(understanding)
  p.understanding.voice.examples=[citation]
  p.evidence=[{key:"e1",id:"one",statement:"Brand line",...citation}]
  return p
}
test("retain the opening and budget product positioning while hiding private spend",()=>{
  assert.deepEqual(independentFacts({
    date:"15 იანვარს ვიხსნებით და ბიუჯეტი ჯერ არ გვაქვს.",
    buyer:"ჩვენი მყიდველი საბიუჯეტო ტექნიკას ეძებს.",
    other:"დაბალბიუჯეტიანი დროის მანქანა. სარეკლამო ბიუჯეტი 590 ლარია.",
    campaign:"500 ლარიანი დაბალბიუჯეტიანი კამპანია.",
    secret:"ბიუჯეტი ათასი და ხუთასი ლარია.", rawNotes:"secret",ownerBudget:500
  }),{date:"15 იანვარს ვიხსნებით",buyer:"ჩვენი მყიდველი საბიუჯეტო ტექნიკას ეძებს.",other:"დაბალბიუჯეტიანი დროის მანქანა."})
})
test("an independent reviewer can agree without inventing a cheaper option",async()=>{
  const opinion={decision:"yes",basis:"fact",tradeoff:"time",reversibleTest:"pilot"}
  const council:StrategyCouncil={brand:opinion,independent:opinion,growth:{audience:"a",byChannel:[],pathway:"p",milestones:"m",trialSpend:"x",goalSpend:"y",measurement:"r"}}
  await adviseStrategy(async<T,>(call:BrandModelCall)=>{
    const support={weakPoint:"ვეთანხმები შედეგების საფუძველზე.",lowerCost:""}
    assert.deepEqual(validateSchema(support,call.schema),[])
    return support as T
  },council,{},async()=>{})
  assert.equal(council.challenges?.lowerCost,"")
})
test("a short description need not invent distinctive features or voice",()=>{
  const u={...understanding,distinctiveSignals:[],openQuestions:[],voice:{traits:[],principles:[],examples:[],behaviors:[]}}
  assert.deepEqual(validateSchema(u,BUSINESS_UNDERSTANDING_SCHEMA),[])
})
test("a private planning snapshot keeps only verified same-brand examples for style",()=>{
  const p=study(), voice=p.understanding!.voice
  const snap=planningDiscoveryPayload(p)
  assert.equal(snap.sources[0]!.text,"")
  assert.ok(!JSON.stringify(snap).includes("EXCLUDED"))
  assert.deepEqual(compileBrandVoice(voice,snap.sources).references,voice.examples)
  assert.equal(compileBrandVoice(voice,publicDiscoveryPayload(snap).sources).references.length,0)
  for(const url of [null,"https://wrong.example/"]) {
    p.sources[0]!.url=url
    assert.deepEqual(compileBrandVoice(voice,planningDiscoveryPayload(p).sources).references,[])
  }
  voice.examples[0]!.exactExcerpt = "ასეთი ციტატა არ არის"
  assert.deepEqual(compileBrandVoice(voice,snap.sources).references,[])
})
test("the director can select only the remaining question or none without deleting research",async()=>{
  const p=study()
  const second={question:"რომელ დღეს იღებთ შეკვეთებს?",whyItMatters:"გახსნის დრო."}
  p.understanding!.openQuestions.push(second)
  for(const questionKeys of [[],["q2"]]) {
    const doc=await directPresentation(p,1,capturedAt,async<T,>(call:BrandModelCall)=>{
      const value={title:"Workshop",lead:"მიმოხილვა.",basis:"interpretation",refs:["e1"],blocks:[],questionKeys}
      assert.deepEqual(validateSchema(value,call.schema),[])
      assert.deepEqual(call.validate!(value),[])
      assert.ok(call.validate!({...value,questionKeys:["q3"]}).length)
      return value as T
    })
    assert.deepEqual(doc.questions,questionKeys.length?[second]:[])
    assert.equal("questionKeys" in doc,false)
    assert.equal(p.understanding!.openQuestions.length,2)
  }
})
test("a supported observation can stand alone in the material preview",async t=>{
  const previous=process.env
  process.env={...previous,OPENAI_API_KEY:"offline-mock",BILLING_MODE:"flitt-sandbox",SOCIAL_STUDIO_ENABLED:"true"}
  t.after(()=>{process.env=previous})
  const pool={query:async()=>({rows:[{name:"brand",notes:""}]})} as unknown as Pool
  const r=await reviewMaterial(new Request("https://app.test/",{method:"POST",body:phrase,headers:{
    "content-type":"text/plain","x-unda-consent":consentVersion,"x-unda-rights":"yes"}}),pool,"owner","brand",
    async<T,>(call:BrandModelCall)=>{
      const result={findings:[{source:phrase,observation:"ტექსტში კითხვაა ნახსენები.",hypothesis:"",question:""}]}
      assert.deepEqual(validateSchema(result,call.schema),[])
      assert.deepEqual(call.validate!(result),[])
      return result as T
    })
  assert.equal(r.status,200)
  assert.equal((await r.json()).findings[0].question,"")
})
