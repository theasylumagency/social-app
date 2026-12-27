import test from "node:test"
import assert from "node:assert/strict"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {WeeklyVideoStatus} from "../src/app/weekly-video-status"
import {cabinetVideo, type VideoOverview, type VideoTask} from "../src/application/weekly-video"
import {formatLabel, formatOptions, parseWeek, supportsFormat, type Placement} from "../src/lib/brand/week"

const cap:VideoOverview["production"]={aiVideo:true,instagramVideoStory:true,availableCredits:29,videoCredits:30,
  renewalConfirmed:false,renewalAt:"2026-12-31T20:00:00.000Z"}
const task:VideoTask={title:"მოძრაობა",date:"2027-01-01",postKey:"p1",fallback:"ფოტოს გამოვიყენებთ.",
  renewalAt:cap.renewalAt,confirmed:false,state:"waiting",job:null,stage:null}
const page=(motion:VideoOverview|undefined,count=0,approved=true)=>renderToStaticMarkup(createElement(WeeklyVideoStatus,{
  motion,count,approved,brand:"brand&one"}))
test("estimate before acceptance shows the shared shortfall and conditional renewal, no automatic publication",()=>{
  assert.equal(page(undefined,2,false),"")
  const html=page({production:cap,tasks:[]},2,false)
  for(const part of ["მაქსიმუმ 60","29 კრედიტი","გვაკლია 31","გაგრძელების შემთხვევაში","მხოლოდ მზა ვიდეოზე","ცალკე თანხმობა"])assert.ok(html.includes(part),part)
  assert.doesNotMatch(html,/2026-|კრედიტები განახლდება/)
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

test("placement labels merge Meta video and reel without changing stored keys or story destinations",()=>{
  for(const channel of ["instagram","facebook"] as const) {
    for(const key of ["video","reel"] as const) {
      assert.equal(formatLabel(key,[channel]),"რილსი")
      assert.deepEqual(formatOptions(channel,key).filter(option=>option.label==="რილსი"),[{key,label:"რილსი"}])
    }
    const options=formatOptions(channel,"image")
    assert.equal(options.filter(option=>option.label==="რილსი").length,1)
    assert.equal(options.some(option=>option.label==="ვიდეოსთორი"),channel==="instagram")
  }
  assert.equal(formatLabel("video_story",["instagram"]),"ვიდეოსთორი")
  assert.equal(formatLabel("video",["facebook","instagram"]),"რილსი")
  assert.equal(formatLabel("video",["linkedin"]),"ვიდეო")
  assert.equal(formatLabel("video",["linkedin","facebook"]),"რილსი / ვიდეო (LinkedIn)")
  assert.deepEqual(formatOptions("linkedin","video").filter(({key})=>key==="reel"||key==="video"),[{key:"video",label:"ვიდეო"}])
})
