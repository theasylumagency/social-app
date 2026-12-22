import test from "node:test"
import assert from "node:assert/strict"
import {validateStudy} from "../src/lib/brand/free-study"
import {initialStudy,initialFrame,carryWeek} from "../src/lib/brand/initial-study"
import {currentWeek} from "../src/application/dashboard/model"
import {findings} from "../src/lib/brand/portrait"
import {propose} from "../src/lib/brand/strategy"

const now=new Date("2026-12-20T11:00:00Z")
const simple={name:"აგრო",notes:"ვთავაზობთ ფერმერებს მიწის დასამუშავებელ ტექნიკას.",website:""}
const site={name:"აგრო",description:"ფერმერული ტექნიკის შერჩევა და მოვლა",url:"https://agro.ge/",topics:["მოტობლოკების შერჩევა","გარანტიის პირობები"],contact:true}

test("confirmation accepts a website or a named business with a description and locks normalized inputs",()=>{
  assert.deepEqual(validateStudy(simple),simple)
  assert.deepEqual(validateStudy({name:"",notes:"",website:"www.agro.ge/catalog/"}),{name:"agro.ge",website:"https://www.agro.ge/",notes:""})
  for(const website of ["http://127.0.0.1","https://[::1]","localhost","https://facebook.com/example","https://user:pass@agro.ge/","site.example","https://example.com?secret=1"])
    assert.equal(validateStudy({...simple,website}),null)
  for(const input of [{notes:""},{name:""},{voice:"constructor"},{topic:"ab"},{notes:"x".repeat(1401)},{notes:"not\u0000allowed"}])
    assert.equal(validateStudy({...simple,...input}),null)
})

test("description-only study uses the owner's facts, no synthetic analytics or sample posts",()=>{
  const result=initialStudy(simple,null,now)
  assert.equal(result.evidence.site,null)
  assert.equal(result.evidence.status,"absent")
  assert.match(result.plan.topic,/ფერმერებს/)
  assert.equal(result.week.items.length,1)
  assert.equal(result.plan.threshold,null)
  assert.equal(result.week.strategy,null)
  assert.equal(result.start,"2026-12-21")
  assert.ok(result.findings.every(f=>!("sample" in f)))
  assert.equal(result.week.items[0]?.date,result.start)
  assert.equal(result.week.priority,result.plan.priority)
  assert.ok(initialFrame(now).weeks.every(w=>w.posts===null&&w.views===null))
})

test("same portrait and planning engines, evidence changes the first-week strategy and cadence",()=>{
  const result=initialStudy({...simple,notes:"",website:site.url},site,now)
  assert.ok(result.strengths.length&&result.gaps.length)
  assert.deepEqual(result.findings.map(f=>f.title),findings(simple.name,result.evidence).map(f=>f.title))
  assert.equal(result.plan.objective,propose(simple.name,result.evidence,initialFrame(now),"demand").objective)
  assert.equal(result.week.items.length,2)
  assert.deepEqual(result.week.items.map(i=>i.channel),["instagram","facebook"])
  assert.match(result.week.items[0]!.title,/მოტობლოკების/)
  assert.match(result.week.items[1]!.title,/გარანტიის/)
  assert.ok(result.week.items.every(item=>item.why&&item.format&&item.date))
  const moved=carryWeek(result,currentWeek(new Date("2027-02-03")),"2027-02-03",["facebook"],"approved-id")
  assert.ok(moved.items.every(item=>item.date>="2027-02-03"&&item.channel==="facebook"))
  assert.deepEqual(moved.items.map(i=>i.title),result.week.items.map(i=>i.title))
  assert.equal(moved.strategy,"approved-id")
  assert.equal(result.week.strategy,null)
  assert.equal(result.week.items[0]?.date,"2026-12-21")
})

test("F1 carry keeps future dates, respects destinations and never duplicates a past placement on refresh",()=>{
  const result=initialStudy(simple,null,now)
  result.engine="f1"
  result.week.items=[
    {title:"A",why:"A",date:"2026-12-21",format:"image",channel:"instagram",channels:["instagram","facebook"]},
    {title:"B",why:"B",date:"2026-12-24",format:"image",channel:"facebook",channels:["facebook"]},
    {title:"C",why:"C",date:"2026-12-26",format:"image",channel:"instagram",channels:["instagram"]},
  ]
  const original=structuredClone(result)
  const first=carryWeek(result,result.start,"2026-12-22",["facebook"],"approved")
  assert.deepEqual(first.items.map(p=>[p.title,p.date,p.channel]),[
    ["A","2026-12-22","facebook"],["B","2026-12-24","facebook"]
  ])
  assert.ok(first.deferred.some(row=>row.includes("C")))
  assert.deepEqual(carryWeek(result,result.start,"2026-12-22",["facebook"],"approved",first),first)
  const refreshed=carryWeek(result,result.start,"2026-12-23",["facebook"],"approved",first)
  assert.deepEqual(refreshed.items.map(p=>p.title),["B"])
  assert.deepEqual(result,original)
})
