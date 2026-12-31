import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { OutlinePresentation } from "../src/app/cabinet/outline-presentation"
import type { OutlineDocument } from "../src/lib/brand/outline-document"

function sample():OutlineDocument {
  return {
    version:1, brand:"სახელოსნო", week:"2026-12-28", goal:"მომხმარებელი ცნობს მასალას.", lead:"ვაჩვენებთ ორ განსხვავებულ ფაქტურას.", ideas:7,
    channels:[
      {channel:"facebook",reason:"აქ შევადარებთ ორ მასალას.",count:1},
      {channel:"instagram",reason:"აქ მკითხველი პროცესს ნახავს.",count:2},
    ],
    editor:{result:"სამი პოსტი.",comparison:"ორივე არხზე ერთი ნიმუში ჩანს."},
    items:[
      {channel:"facebook",date:"2027-01-03",title:"შედარება",format:"carousel",why:"განსხვავება ადვილად შესამჩნევია."},
      {channel:"instagram",date:"2026-12-29",title:"რა ქნას ოსტატმა?",format:"reel",why:"ხელობის ჩვენება.",signal:"შეკითხვები ნაკერზე.",visual:"ორი კადრი."},
      {channel:"instagram",date:"2027-01-03",title:"მეორე ნიმუში",format:"video",why:"ვაჩვენებთ პროცესს."},
    ],
  }
}

function render(document:OutlineDocument) {
  return new JSDOM(renderToStaticMarkup(createElement(OutlinePresentation,{document}))).window.document
}

test("outline studio leads with a grouped calendar, separates format from rationale and discloses details on demand",()=>{
  const doc=sample()
  const page=render(doc)
  assert.match(page.querySelector(".ps-studio .ps-cover")!.textContent,/პასუხისმგებელი რედაქტორი.*სახელოსნო.*3 პოსტის ჩანაფიქრი/)
  assert.deepEqual(Array.from(page.querySelectorAll("time"),t=>t.dateTime),["2026-12-29","2027-01-03"])
  assert.equal(page.querySelectorAll(".op-day")[1]!.querySelectorAll("article").length,2)
  const posts=page.querySelectorAll("article")
  assert.equal(posts[0]!.querySelector("h4")!.textContent,"რა ქნას ოსტატმა?")
  assert.deepEqual(Array.from(posts,p=>p.querySelector(".op-meta span")?.textContent),["Reel","კარუსელი","ვიდეოპოსტი"])
  assert.equal(doc.items[0]!.title,"შედარება")
  assert.match(posts[0]!.querySelector("details")!.textContent,/ორი კადრი.*შეკითხვები ნაკერზე/)
  assert.equal(page.querySelector("details[open],button,form,.op-need,.op-shared"),null)
  assert.match(page.querySelector(".op-decisions")!.textContent,/იდეები · 7.*ორ მასალას.*პროცესს ნახავს.*ერთი ნიმუში/)
  assert.ok(page.body.textContent!.indexOf("მეორე ნიმუში")<page.body.textContent!.indexOf("იდეები · 7"))
  assert.match(page.body.textContent!,/არაფერი გამოქვეყნდება/)
})

test("only agreed source links and actual owner requests appear, without duplicating identical requests",()=>{
  const doc=sample()
  doc.items[0]!.sharedWith=["instagram","instagram","facebook"]
  doc.items[0]!.needs=["ნიმუშის ნებართვა"," ნიმუშის ნებართვა "]
  doc.editor!.unresolved="საჭიროა თანხმობა"
  doc.review=["საჭიროა თანხმობა"]
  const page=render(doc)
  assert.equal(page.querySelectorAll(".op-shared").length,1)
  assert.equal(page.querySelector(".op-shared")!.textContent,"საერთო მასალა · Instagram")
  assert.equal(page.querySelectorAll(".op-need p").length,2)
  assert.equal(page.querySelector(".op-need p")!.textContent,"ნიმუშის ნებართვა")
  assert.equal(page.querySelector(".op-need")!.closest("details"),null)
  assert.match(page.body.textContent!,/საჭიროა თანხმობა/)
})

test("a deliberate pause does not invent posts, media, owners or actions",()=>{
  const page=render({version:1,brand:"<script>test</script>",week:"2026-12-28",goal:"შედეგები შევაფასოთ.",lead:"",
    channels:[{channel:"linkedin",count:0,reason:"გაგრძელებამდე პასუხს ველით."}],items:[]})
  assert.equal(page.querySelector("article,time,form,button,script,.op-shared,.op-need"),null)
  assert.match(page.querySelector("h3")!.textContent,/დაგეგმილი არ არის/)
  assert.match(page.querySelector(".ps-cover")!.textContent,/შედეგები შევაფასოთ/)
  assert.match(page.querySelector(".op-decisions")!.textContent,/LinkedIn.*გაგრძელებამდე პასუხს ველით/)
})
