import test from "node:test"
import assert from "node:assert/strict"
import {cabinetLinks} from "../src/app/cabinet/dock-links"
import {navigation} from "../src/lib/brand/access"
import {findings,validAnswer,type Evidence} from "../src/lib/brand/portrait"

const empty:Evidence={host:"",site:null,observed:"",status:"absent",saved:false,accounts:[],answers:{topic:null,voice:null},history:[]}

test("paid and free cabinets keep shared sections in order, without locks or empty study sections",()=>{
  assert.deepEqual(navigation(false).map(t=>t[0]),["overview","brand","strategy","week","subscription","account"])
  assert.deepEqual(navigation(false,false).map(t=>t[0]),["overview","subscription","account"])
  const links=cabinetLinks("research",false)
  assert.deepEqual(links.filter(t=>!t.more).map(t=>t.key),["overview","brand","strategy","week"])
  assert.deepEqual(links.filter(t=>t.current).map(t=>t.href),["/cabinet?tab=brand"])
  assert.equal(cabinetLinks("week",false,"&plan=solo&period=year").find(t=>t.current)?.href,"/cabinet?tab=week&plan=solo&period=year")
  assert.deepEqual(navigation(true).map(t=>t[0]),["overview","brand","strategy","week","content","results","connections","subscription","account"])
})
test("unknown sources do not imply research, topics, a form of address, or brand approval",()=>{
  const items=findings("სახელი",empty)
  assert.deepEqual(items.map(t=>t.state),["idea","open","open"])
  assert.deepEqual(items.map(t=>t.links),[["team"],[],[]])
})
test("account name differences link only the appropriate sources, without invented posts",()=>{
  const account={name:"Example",channel:"Facebook"}
  const [first,second]=findings("მაგალითი",{...empty,accounts:[account]})
  assert.deepEqual(first?.links,["team","social"])
  assert.equal(first?.sample,"მაგალითი · Example")
  assert.equal(second?.state,"open")
})
test("a website heading stays a suggestion, then an explicit choice changes the example",()=>{
  const e:Evidence={...empty,site:{name:"საიტი",url:"https://example.com",topics:["მთავარი","წიგნის აკინძვა"],contact:false,description:""}}
  const suggestion=findings("მაგალითი",e)[1]!
  assert.equal(suggestion.state,"idea")
  assert.match(suggestion.title,/წიგნის აკინძვა/)
  assert.deepEqual(suggestion.links,["web"])
  e.answers.topic={value:"ყდის მოვლა",version:"11"}
  e.answers.voice={value:"informal",version:"13"}
  const chosen=findings("მაგალითი",e)
  assert.equal(chosen[1]?.state,"confirmed")
  assert.match(chosen[1]!.sample,/ყდის მოვლა.*გინდა/)
  assert.equal(chosen[2]?.state,"confirmed")
  assert.deepEqual(chosen[1]?.links,["team"])
})
test("answer validation rejects unknown keys, control characters and oversized values",()=>{
  for(const v of ["formal","informal"])assert.ok(validAnswer("voice",v))
  for(const v of ["","constructor","toString","random"])assert.ok(!validAnswer("voice",v))
  for(const v of ["a","a".repeat(181),"a\0bc","raw\nline"])assert.ok(!validAnswer("topic",v))
  assert.ok(!validAnswer("site","anything"))
})
