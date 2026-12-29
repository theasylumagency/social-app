import {createElement as h} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {JSDOM} from "jsdom"
import test from "node:test"
import assert from "node:assert/strict"
import {IntakeView,ProgressView,StudioResult} from "../src/app/cabinet/studio-path"
import {NETWORKS,type ChannelReport} from "../src/blueprints/social/strategy/channel-study"

const ctx={brandId:"a",brandName:"Sample",meta:{page:"Example",username:"",
  facebook:{csrf:"not-for-markup",url:"/api/meta/trial"},instagram:{needsName:true,csrf:"not-for-markup",url:"/api/meta/trial?panel=channels"}}}
const reports=NETWORKS.map((channel):ChannelReport=>({channel,connected:channel==="facebook",summary:"earlier "+channel,advice:"advice",unknown:"unknown",evidence:"evidence"}))
const previous={revision:2,active:["facebook" as const],reports}
const study={id:"s",revision:3,status:"running",stage:"buyer_decision",summary:"",questions:[],goals:[],prices:0,error:null}
test("studio starts only by deliberate choice, identifies the account and preserves prior findings after a new connection",()=>{
 const page=new JSDOM(renderToStaticMarkup(h(IntakeView,{ctx,previous,disabled:false,enabled:true,
    start:()=>assert.fail(),intake:{changed:true,previous:true,active:["facebook","instagram"],names:{facebook:"Owner",instagram:"@example"}}})))
 const doc=page.window.document
 assert.equal(doc.querySelectorAll(".rs-connected").length,2)
 for(const phrase of ["Owner","@example","დაემატა Instagram","კვლევის განახლება","earlier instagram"])assert.ok(doc.body.textContent?.includes(phrase))
 assert.doesNotMatch(doc.body.innerHTML,/not-for-markup/)
 assert.equal(doc.querySelectorAll("form").length,0)
 page.window.close()
})
test("progress renders only supplied facts, lengths and optional evidence, no invented price comparison or timer",()=>{
 const p={attempts:0,elapsed:123,sources:9,audiences:3,comparisons:5}
 const show=(preview?:{offers:{name:string;price:string|null;source:string;offer:string}[]})=>renderToStaticMarkup(h(ProgressView,
   {previous:undefined,brandName:"Sample",study:{...study,progress:{...p,...(preview?{preview}:{})}}}))
 assert.doesNotMatch(show(),/sp-offer|წმ|₾/)
 const text=show({offers:[{name:"store",price:"27 EUR",offer:"<script>alert(1)</script>",source:"example.org"}]})
 assert.match(text,/27 EUR/)
 assert.match(text,/example.org/)
 assert.doesNotMatch(text,/<script>/)
})
test("progress explains differing offers before prices, with Tbilisi dates and isolated GEL amounts",()=>{
 const offers=["2200 GEL","1250000.50 GEL","2200 GEL + delivery","from 2200 GEL","27 EUR",null].map((price,i)=>({
    name:"store "+i,source:"example.org",offer:i?"7 hp":"9 hp",price,capturedAt:i?"invalid":"2026-12-28T20:15:00Z"}))
 const progress={attempts:1,elapsed:190,sources:4,audiences:3,comparisons:5,preview:{offers}}
 const show=(stage:string)=>renderToStaticMarkup(h(ProgressView,{brandName:"Sample",previous:undefined,study:{...study,stage,progress}}))
 const page=new JSDOM(show("buyer_decision"))
 const doc=page.window.document
 const intro=doc.querySelector(".sp-facts>p")!
 assert.match(intro.textContent!,/კომპლექტაცია.*მხოლოდ ფასი.*პირობებით/)
 assert.ok(intro.nextElementSibling?.classList.contains("sp-offer"))
 assert.deepEqual([...doc.querySelectorAll(".sp-price")].map(el=>el.textContent),
   ["2\u00a0200\u00a0₾","1\u00a0250\u00a0000,50\u00a0₾","2200 GEL + delivery","from 2200 GEL","27 EUR"])
 assert.equal(doc.querySelector(".sp-offer small")?.textContent,"example.org · 29.12.2026")
 assert.equal(doc.querySelectorAll(".sp-offer strong").length,0)
 assert.doesNotMatch(doc.body.textContent!,/Invalid Date|190/)
 assert.match(doc.body.textContent!,/უკვე შევისწავლეთ.*გვერდი დახურო.*კვლევა გაგრძელდება/)
 assert.doesNotMatch(show("specialists"),/უკვე შევისწავლეთ/)
 page.window.close()
})
test("specialist summaries appear before the report and show prior evidence only for a matching channel",()=>{
 const view={token:"new",week:"2026-12-21",strategy:null,plan:null,posts:null,previousResearch:previous,study:{...study,status:"ready"},
   channelStudy:{key:"second",active:["facebook" as const,"instagram" as const],status:"ready" as const,reports:reports.map(r=>({...r,summary:"now "+r.channel,connected:r.channel!=="linkedin"}))}}
 const page=new JSDOM(renderToStaticMarkup(h(StudioResult,{ctx,view,disabled:false,children:"long report"})))
 const doc=page.window.document
 assert.equal(doc.querySelectorAll(".sp-pair").length,3)
 const instagram=doc.querySelectorAll(".sp-pair")[1]!
 assert.match(instagram.textContent,/earlier instagram/)
 assert.match(instagram.textContent,/now instagram/)
 assert.doesNotMatch(instagram.textContent,/facebook/)
 assert.ok(doc.body.textContent!.indexOf("now linkedin")<doc.body.textContent!.indexOf("long report"))
 page.window.close()
})
