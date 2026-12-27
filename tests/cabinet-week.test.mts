import assert from "node:assert/strict"
import test from "node:test"
import {shift} from "../src/application/analytics/brand-overview"
import {propose,type Frame,type StrategyScreen} from "../src/lib/brand/strategy"
import {recommend,parseWeek,permittedWeek,localDate} from "../src/lib/brand/week"

const start="2026-12-14",now=new Date("2026-12-14T08:00:00Z")
function sample(){
  const frame:Frame={status:"ready",channels:["facebook","instagram"],byChannel:[],
    weeks:Array.from({length:8},(_,i)=>({date:shift(start,7*i-50),posts:1,views:12,engagement:3}))}
  const draft=propose("One",{host:"",site:null,observed:"",status:"absent",saved:false,
    accounts:[],answers:{topic:null,voice:null},history:[]},frame,"awareness")
  return {draft,frame,current:null,archive:[],previous:[],warning:"",version:"a".repeat(64)} satisfies StrategyScreen
}
test("plan derives placements from strategy, not a quota, and separates a lack of data from measured zero",()=>{
  const v=sample()
  const plan=()=>recommend(v,start,start,"One")
  assert.equal(plan().items.length,1)
  assert.equal(plan().stage,2)
  v.frame.weeks.at(-1)!.views=null
  assert.match(plan().basis,/უცნობია/)
  assert.equal(plan().items.length,1)
  v.frame.weeks.at(-1)!.views=0
  assert.equal(plan().items.length,2)
  assert.equal(plan().stage,0)
  assert.deepEqual(plan().items.map(p=>p.channel),["facebook","instagram"])
  v.draft.priority="dialogue";v.draft.signal="engagement";v.draft.format="series"
  assert.equal(plan().items.length,3)
  assert.ok(plan().items.every(p=>p.why&&p.title))
  const late=recommend(v,start,shift(start,6),"One")
  assert.equal(late.items.length,1)
  assert.equal(late.deferred.length,2)
  v.frame.channels=[]
  assert.equal(plan().items.length,0)
  assert.equal(plan().deferred.length,3)
})
test("Tbilisi boundaries, no fabricated past entries, allow explicit pause and require a reason",()=>{
  assert.equal(localDate(new Date("2026-12-13T20:00:00Z")),start)
  assert.equal(permittedWeek("2026-12-15",now),false)
  assert.equal(permittedWeek("2026-12-28",now),false)
  const form=new FormData()
  form.set("action","weekly.edit");form.set("version","1".repeat(64));form.set("reason","pause")
  form.set("edit",JSON.stringify({focus:"Observation",stage:0,items:[]}))
  assert.equal(parseWeek(form,start,now)?.action,"edit")
  assert.equal(parseWeek(form,shift(start,-7),now),null)
  const plan=recommend(sample(),start,start,"One")
  for(const patch of [{date:"2026-12-21"},{why:"  "},{channel:"__proto__"},{format:"bad"}]){
    form.set("edit",JSON.stringify({...plan,items:[{...plan.items[0],...patch}]}))
    assert.equal(parseWeek(form,start,now),null)
  }
  form.set("action","weekly.review")
  assert.equal(parseWeek(form,start,now),null)
  assert.equal(parseWeek(form,shift(start,-7),now)?.action,"review")
  form.set("reason"," ")
  assert.equal(parseWeek(form,shift(start,-7),now),null)
})
test("a large weekly edit preserves every placement and validates even the last post",()=>{
  const {items:[first]}=recommend(sample(),start,start,"One")
  const items=Array.from({length:101},(_,i)=>({...first!,title:"პოსტი "+(i+1),why:"ახალი თემა ".repeat(40)}))
  const form=new FormData()
  form.set("action","weekly.edit");form.set("version","1".repeat(64));form.set("reason","launch")
  const parse=()=>{
    form.set("edit",JSON.stringify({focus:"Launch",stage:0,items}))
    return parseWeek(form,start,now)
  }
  const cmd=parse()
  assert.ok(cmd?.action==="edit")
  assert.equal(cmd.edit.items.length,101)
  assert.equal(cmd.edit.items[100]!.title,"პოსტი 101")
  items[100]!.date="2026-12-21"
  assert.equal(parse(),null)
})
