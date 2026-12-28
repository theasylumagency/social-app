import test from "node:test"
import assert from "node:assert/strict"
import { illustrationReserve, videoAllowed, type Schedule } from "../src/application/illustration-reserve"
const start="2026-12-28",end="2027-01-11"
const week:Schedule={brand:"a",week:start,items:[...Array(20).fill({format:"image"}),...Array(5).fill({format:"reel"})],covered:[],made:[]}
test("two weeks without history keep 20+20+10, at 70 video is possible and at 69 it stops",()=>{
 const r=illustrationReserve([week],start,end)
 assert.deepEqual(r,{planned:25,forecast:25,usingCurrent:true,total:50})
 assert.equal(videoAllowed(70,r.total),true)
 assert.equal(videoAllowed(69,r.total),false)
 assert.equal(videoAllowed(30,r.total),false)
 assert.equal(illustrationReserve([week],start,"2027-01-04").total,25)
})
test("reserve is pooled, ignores paid and reserved slots and counts one shared original once",()=>{
 const second:Schedule={brand:"b",week:start,items:[{format:"carousel",visual:{frames:[1,2,3,4]}},
   {format:"image",sharedAssetId:"s"},{format:"image",sharedAssetId:"s"},{format:"text"},
   {format:"video",replacementImages:3},{format:"image",visual:{source:"client_original"}}],covered:["p1:1","p1:2"],made:[]}
 assert.equal(illustrationReserve([week,second],start,"2027-01-04").total,31)
 assert.equal(illustrationReserve([{...week,made:["p21"],covered:["p1:0"]}],start,"2027-01-04").total,23)
})
test("an actual upcoming plan supersedes extrapolation on those days",()=>{
 const last={...week,week:"2026-12-21"}
 assert.equal(illustrationReserve([last,week,{...week,week:"2027-01-04",items:[{format:"image"}]}],start,end).total,26)
 assert.equal(illustrationReserve([last],start,end).total,50)
 assert.equal(illustrationReserve([week],"2026-12-29","2027-01-04").total,0)
})
