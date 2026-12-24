import assert from "node:assert/strict"
import test from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PaidBriefing, StudyBriefing } from "../src/app/cabinet/briefing"
import { type BriefingData } from "../src/infrastructure/postgres/cabinet-briefing-store"
import { type FreeStudy } from "../src/lib/brand/free-study"
import { initialStudy, type StudyResult } from "../src/lib/brand/initial-study"
import { type Placement } from "../src/lib/brand/week"

const now=new Date("2026-10-14T12:00Z")
const input={name:"შენახული ბრენდი",website:"",notes:"ვამზადებთ ავეჯს ბინებისთვის."}
const result=initialStudy(input,null,now)
const study:FreeStudy={...input,brandId:"current",status:"ready",result,createdAt:now.toISOString(),retryAt:null,durationMs:1,error:""}
const current={brand:"current",brandName:"ახალი სახელი",notes:"შეკვეთით დამზადებული ავეჯი",website:"",
  week:"2026-12-21",today:"2026-12-24",study}
const blank:BriefingData={objective:null,summary:null,focus:null,items:null,note:null,drafts:[],approved:false,due:null}
const paid=(data:Partial<BriefingData>={},brand=current.brand)=>JSDOM.fragment(renderToStaticMarkup(createElement(PaidBriefing,{
  ...current,brand,data:{...blank,...data}
})))
const free=(report:StudyResult)=>JSDOM.fragment(renderToStaticMarkup(createElement(StudyBriefing,{
  study:{...study,result:report}
})))
const item:Placement={title:"ოთახის მოწყობა",date:"2026-12-25",channel:"facebook",format:"text",why:""}

test("free study starts with a buyer hypothesis and a concrete idea, without a subscription or social prompt",()=>{
  const question="რამდენი ადგილი დამრჩება ოთახში?"
  const firstTest="ვაჩვენოთ ოთახი ავეჯის განთავსებამდე და შემდეგ."
  const research={buyers:[{question,firstTest}]} as NonNullable<StudyResult["research"]>
  const doc=free({...result,research})
  assert.equal(doc.querySelector("h2")?.textContent,question)
  assert.equal(doc.querySelector(".ub-lead p")?.textContent,firstTest)
  assert.ok(doc.textContent.includes(result.plan.objective))
  assert.ok(doc.textContent.includes(result.week.items[0]!.title))
  for(const tab of ["brand","strategy","week"])assert.ok(doc.querySelector('a[href="/cabinet?tab='+tab+'"]'))
  assert.ok(doc.querySelector('a[href="/research"]'))
  assert.equal(doc.querySelector('a[href*="subscription"],a[href*="connections"]'),null)
})

test("older studies retain a recommendation and a dated first week after an upgrade",()=>{
  assert.equal(free(result).querySelector("h2")?.textContent,result.week.focus)
  const doc=paid({objective:result.plan.objective})
  assert.equal(doc.querySelector("h2")?.textContent,result.week.focus)
  assert.match(doc.textContent,/პირველი კვირა .*ოქტ/)
  assert.ok(doc.querySelector('a[href="/research?view=initial"]'))
  assert.doesNotMatch(doc.textContent,/დამტკიცებულია|განსახილველია|დაგეგმილი/)
})

test("a saved study for another brand never appears, even if there is no current work",()=>{
  const doc=paid({},"different")
  assert.ok(doc.textContent.includes(current.notes))
  assert.equal(doc.querySelector('a[href*="research"]'),null)
  assert.equal(doc.textContent.includes(study.name),false)
  assert.equal(doc.textContent.includes(result.week.focus),false)
})

test("current planning takes precedence, showing the closest remaining idea in local time",()=>{
  const doc=paid({focus:"მცირე ბინების მოწყობა",items:[
    {...item,date:"2026-12-22",title:"ადრინდელი თემა"},
    {...item,date:"2026-12-27",title:"კვირის ბოლო თემა"},
    item
  ]})
  assert.equal(doc.querySelector("h2")?.textContent,"მცირე ბინების მოწყობა")
  assert.equal(doc.querySelector("h3")?.textContent,item.title)
  assert.match(doc.textContent,/პირველი კვლევა/)
  assert.doesNotMatch(doc.textContent,/ადრინდელი თემა|ბოლო თემა|დაგეგმილი/)
  assert.equal(doc.querySelector("time")?.dateTime,item.date)
})

test("a note, pending copies and approved copies have different labels, never inferred publication",()=>{
  const note=paid({note:"ახალი თემა"})
  assert.match(note.textContent,/შენი ჩანაწერი/)
  assert.doesNotMatch(note.textContent,/დამტკიცებულია|განსახილველია/)
  const drafts=["საძინებლის მოწყობა","ავეჯის ზომები"]
  const pending=paid({drafts,focus:"შემოდგომის კოლექცია"})
  assert.match(pending.textContent,/განსახილველია · 2 პოსტი/)
  assert.equal(pending.querySelector("h2")?.textContent,drafts[0])
  assert.equal(pending.querySelector("a")?.getAttribute("href"),"/cabinet?tab=content")
  const ready=paid({drafts,approved:true})
  assert.match(ready.textContent,/დამტკიცებულია · 2 პოსტი/)
  assert.doesNotMatch(ready.textContent,/გამოქვეყნდა|განსახილველია/)
})

test("only an imminent schedule without publishing access promotes a connection check",()=>{
  const doc=paid({due:"instagram",drafts:["საძინებლის მოწყობა"]})
  assert.match(doc.querySelector(".ub-blocked")?.textContent??"",/Instagram.*24/)
  assert.equal(doc.querySelector("a")?.getAttribute("href"),"/cabinet?tab=connections")
  assert.ok(doc.querySelector(".ub-brief"))
  assert.equal(paid().querySelector(".ub-blocked"),null)
})
