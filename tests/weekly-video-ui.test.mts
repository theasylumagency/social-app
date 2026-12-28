import test from "node:test"
import assert from "node:assert/strict"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {WeeklyVideoStatus} from "../src/app/weekly-video-status"
import {cabinetVideo, type VideoOverview, type VideoTask} from "../src/application/weekly-video"
import {parseWeek, supportsFormat, type Placement} from "../src/lib/brand/week"

const cap:VideoOverview["production"]={aiVideo:true,instagramVideoStory:true,availableCredits:19,videoCredits:20,
  renewalConfirmed:false,renewalAt:"2026-12-31T20:00:00.000Z"}
const task:VideoTask={title:"მოძრაობა",date:"2027-01-01",postKey:"p1",fallback:"ფოტოს გამოვიყენებთ.",
  renewalAt:cap.renewalAt,confirmed:false,state:"waiting",job:null,stage:null,referenceCount:1}
const page=(motion:VideoOverview|undefined,count=0,approved=true)=>renderToStaticMarkup(createElement(WeeklyVideoStatus,{
  motion,count,approved,brand:"brand&one"}))
test("estimate before acceptance shows the shared shortfall and conditional renewal, no automatic publication",()=>{
  assert.equal(page(undefined,2,false),"")
  const html=page({production:cap,tasks:[]},2,false)
  for(const part of ["ვიდეო ღირს 20 კრედიტი","მაქსიმუმ 40","19 კრედიტი","გვაკლია 21","გაგრძელების შემთხვევაში","მხოლოდ მზა ვიდეოზე","ცალკე თანხმობა"])assert.ok(html.includes(part),part)
  assert.match(html,/1–3 ფოტო/)
  assert.doesNotMatch(html,/2026-|კრედიტები განახლდება|ავტომატურად დაიწყებს/)
})
test("both funded and unfunded briefs require a photo choice before charging or resuming",()=>{
  const show=(edit:Partial<VideoTask>)=>page({production:cap,tasks:[{...task,referenceCount:0,...edit}]})
  for (const state of ["pending","waiting"] as const) {
    const html=show({state})
    assert.match(html,/href="\/cabinet\?tab=content#reel-director"/)
    assert.match(html,/1–3 ფოტო.*კრედიტები არ დაიჯავშნება/)
    assert.doesNotMatch(html,/ავტომატურად გაგრძელდება|წარმოების რიგშია/)
  }
  assert.match(show({state:"pending",referenceCount:3}),/არჩეულია 3 ფოტო/)
  assert.doesNotMatch(show({state:"expired"}),/reel-director|1–3 ფოტო/)
})
test("waiting, expired and deferred ideas retain alternatives and use Tbilisi cutoffs",()=>{
  const show=(edit:Partial<VideoTask>)=>page({production:cap,tasks:[{...task,...edit}]})
  assert.match(show({}),/ფოტოს გამოვიყენებთ/)
  assert.match(show({confirmed:true}),/კრედიტები განახლდება/)
  assert.doesNotMatch(show({confirmed:true}),/ფოტოს გამოვიყენებთ/)
  assert.match(show({confirmed:true,date:"2026-12-31"}),/ფოტოს გამოვიყენებთ/)
  assert.match(show({state:"expired"}),/არ ჩამოგეჭრათ.*ფოტოს გამოვიყენებთ/)
  const html=page({production:{...cap,deferred:[{title:task.title,goal:"გაცნობა",renewalAt:null,fallback:null}]},tasks:[]})
  assert.match(html,/წინა კვირიდან.*მოძრაობა.*გაცნობა/)
})
test("only completed clips have previews and failed jobs show no debit",()=>{
  const show=(stage:string)=>page({production:cap,tasks:[{...task,state:"linked",job:"job-7",stage}]})
  assert.match(show("ready"),/video.*brand%26one.*job-7/)
  for(const stage of ["unknown","failed"]){
    assert.doesNotMatch(show(stage),/<video/)
    assert.match(show(stage),/არ ჩამოგეჭრათ/)
  }
})
test("weekly editor retains genuine footage and uses compatible placements",()=>{
  const item:Placement={title:"ჩვენი სახელოსნო",date:"2026-12-29",why:"გაცნობა",channel:"linkedin",format:"video",videoSource:"original"}
  const form=new FormData()
  form.set("action","weekly.edit")
  form.set("version","a".repeat(64))
  form.set("reason","შეცვლა")
  const parse=(value:object)=>{
    form.set("edit",JSON.stringify({focus:"გაცნობა",items:[value],stage:1}))
    return parseWeek(form,"2026-12-28",new Date("2026-12-28T08:00:00Z"))
  }
  const result=parse(item)
  assert.ok(result?.action==="edit")
  assert.deepEqual(result.edit.items,[item])
  assert.equal(parse({...item,videoSource:"bogus"}),null)
  assert.equal(cabinetVideo(item,cap),false)
  assert.equal(cabinetVideo({...item,videoSource:"illustrative"},cap),true)
  assert.equal(parse({...item,format:"video_story"}),null)
  assert.equal(supportsFormat("instagram","video_story"),true)
  assert.equal(cabinetVideo({...item,channel:"instagram",format:"video_story",videoSource:"illustrative"},{...cap,instagramVideoStory:false}),false)
})
