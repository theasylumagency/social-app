import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {respond,selectChoice,type WeekContext} from "../src/lib/brand/decision-replies"
import {parseDiscussion} from "../src/lib/brand/discussion"

const week:WeekContext={kind:"week",start:"2026-12-14",today:"2026-12-15",item:null,editable:true,canAccept:true,
  plan:{strategy:"1",goal:"გავაცნოთ ავტორი",priority:"awareness",signal:"views",brief:"",stage:1,focus:"გავაცნოთ თავი",
    basis:"ეპიზოდი და ტექსტი",watch:"ვაკვირდებით ნახვებს.",deferred:[],
    items:[{date:"2026-12-16",title:"ნაწყვეტი",why:"მოკლე შესავალი",channel:"facebook",format:"text"},
      {date:"2026-12-17",title:"თავი",why:"პირველი თავი ხუთშაბათს იხსნება.",channel:"facebook",format:"image"}]}}
const post={...week,item:1}
test("the same date can be a question, suggestion, or direct edit",()=>{
  const query=respond(post,"რატომ ხუთშაბათი?")
  assert.equal(query.outcome,"answered");assert.match(query.reply,/ხუთშაბათს იხსნება/)
  const offer=respond(post,"პარასკევს ხომ არ ჯობია?")
  assert.equal(offer.outcome,"proposed")
  assert.equal(offer.change,undefined)
  assert.equal(selectChoice(post,offer.choices[1]!).outcome,"declined")
  assert.deepEqual(selectChoice(post,offer.choices[0]!).change,{kind:"move",indexes:[1],date:"2026-12-18"})
  assert.deepEqual(respond(post,"პარასკევს გადავიტანოთ.").change,{kind:"move",indexes:[1],date:"2026-12-18"})
  assert.equal(respond(post,"paraskevs xom ar jobia?").outcome,"proposed")
  assert.equal(week.plan.items[1]!.date,"2026-12-17")
})
test("multiple items disambiguate, a date conflict, elapsed time, uncertainty and negation never auto-apply",()=>{
  const q=respond(week,"პარასკევს გადავიტანოთ")
  assert.equal(q.outcome,"clarify");assert.equal(q.change,undefined)
  assert.deepEqual(selectChoice(week,q.choices[1]!).change,{kind:"move",indexes:[1],date:"2026-12-18"})
  const second=respond(week,"მეორე",q)
  assert.equal(second.change,undefined)
  assert.deepEqual(selectChoice(week,second.choices[0]!).change,{kind:"move",indexes:[1],date:"2026-12-18"})
  for(const phrase of ["ოთხშაბათს გადავიტანოთ","პარასკევს გადავიტანოთ?","ორშაბათს გადავიტანოთ","პარასკევს არ გადავიტანოთ",
    "ნუ გადაიტან პარასკევს","„პარასკევს გადავიტანოთ“","მომავალ კვირას პარასკევს გადავიტანოთ","პარასკევს ან შაბათს გადავიტანოთ",
    "რაღაც ჩვენი არ არის","რატომ პარასკევს?","არ მინდა გადატანა","გამოაქვეყნე პარასკევს","პარასკევს გადავიტანოთ, თუ არ იწვიმებს"])
    assert.equal(respond(post,phrase).change,undefined,phrase)
  assert.equal(respond({...post,editable:false},"პარასკევს გადაიტანე").change,undefined)
})
test("a voice transcript is just text, a client cannot supply a change",()=>{
  const f=new FormData()
  f.set("target","main");f.set("version","a".repeat(64));f.set("key",randomUUID())
  f.set("kind","message");f.set("text","  რატომ?  ");f.set("change","approve")
  assert.deepEqual(parseDiscussion(f,true)?.input,{kind:"message",text:"რატომ?"})
  f.set("kind","acceptWeek");assert.equal(parseDiscussion(f,false),null)
  f.set("kind","select");f.set("parent",randomUUID());f.set("index","-1");assert.equal(parseDiscussion(f,true),null)
  f.set("kind","message");f.set("text","ა".repeat(1201));assert.equal(parseDiscussion(f,true),null)
  f.set("text","a");f.set("target","post-"+"a".repeat(24));assert.equal(parseDiscussion(f,false),null)
})
