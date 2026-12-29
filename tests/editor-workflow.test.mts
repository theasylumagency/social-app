import test from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import type { Pool } from "pg"
import { materialContext,readPhotos } from "../src/infrastructure/postgres/editor-photos"
import { textReview } from "../src/infrastructure/postgres/editor-signoff"
import { preparationView } from "../src/application/weekly-planning/preparation"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import { scheduleFixture,copyFixture } from "./weekly-posts-fixture"

const run={id:"run",version:1,brandId:"brand",ownerId:"owner",week:"2026-12-28",payload:{review:{concerns:[]}}} as unknown as PlanningRun
test("only revised wording loses acceptance, pending linked proposal leaves seven texts available",()=>{
  const outline=scheduleFixture()
  outline.posts=Array.from({length:9},(_,index)=>{
    const p=scheduleFixture().posts[0]!
    if(index===1||index===6)p.visual.source="client_original"
    return p
  })
  const copies=Object.fromEntries(outline.posts.map((_,index)=>["p"+(index+1),copyFixture()]))
  const posts={runId:run.id,status:"ready",step:"ready",approvedAt:null,leaseUntil:null,error:null,updatedAt:"2026-12-29",
    payload:{outline,copies,repairs:0,studioReview:true,review:{summary:"",issues:[]}}} as PostsBatch
  const tasks=preparationView(run,posts.payload,[])
  const group=["p2","p7"]
  const first=textReview(run,posts,tasks,new Set())
  assert.equal(first.summary.available,9)
  assert.equal(first.summary.waiting,2)
  const partial=textReview(run,posts,tasks,new Set(),group)
  assert.equal(partial.summary.available,7)
  assert.deepEqual(partial.summary.holds,{p2:"proposal",p7:"proposal"})
  assert.ok(partial.receipts.every(r=>!group.includes(r.key)))
  const accepted=new Set(first.receipts.map(r=>r.revision))
  outline.posts[0]!.visual.description="სხვა ფონი"
  assert.equal(textReview(run,posts,tasks,accepted).summary.approved,9)
  for(const key of group)copies[key]!.variants[0]!.caption="ახალი ტექსტი"
  const next=textReview(run,posts,tasks,accepted)
  assert.equal(next.summary.approved,7)
  assert.deepEqual(next.summary.availableKeys,group)
  assert.ok(tasks.every(t=>t.answer===null))
  assert.equal(posts.approvedAt,null)
  posts.payload.review!.issues.push({postKey:"p2",severity:"blocking",message:"საჭიროა დაზუსტება"})
  const held=textReview(run,posts,tasks,accepted)
  assert.deepEqual(held.summary.availableKeys,["p7"])
  assert.deepEqual(held.summary.holds,{p2:"review"})
})

test("no photos starts private website inspection with actual image data, tolerates unavailable candidates and offers no file or usage credentials",async()=>{
  const website="https://brand.example"
  const pixels=await sharp({create:{width:200,height:400,channels:3,background:"#123456"}}).webp().toBuffer()
  const calls:string[]=[]
  const m={mode:"unavailable",requestId:"id",uploaded:0,postKeys:["p1"]} as const
  const result=await materialContext({} as Pool,run,"turn",{...m,postKeys:["p1"]},{text:"რა ჩანს?",postKeys:["p1"]},
    scheduleFixture().posts,website,async<T,>(call:BrandModelCall)=>{
      assert.equal(call.step,"material_review")
      assert.equal((await sharp(call.materialJpeg!).metadata()).format,"jpeg")
      assert.doesNotMatch(JSON.stringify(call.input),/data:image|https:/)
      return {observation:"ერთი ხედი."} as T
    },async()=>["/one.jpg","/two.webp","https://wrong.example/x.jpg"].map((url,i)=>({
      url:new URL(url,website).href,page:website+"/p/model",label:"სურათი "+i,
    })),async url=>{
      calls.push(url)
      if(url.endsWith(".jpg"))throw Error("temporary")
      return {requestedUrl:url,finalUrl:url,mediaType:"image/webp",contentHash:"h",content:pixels}
    })
  assert.deepEqual(calls,[website+"/one.jpg",website+"/two.webp"])
  assert.equal(result.observation,"ერთი ხედი.")
  assert.deepEqual(result.images,[{page:website+"/p/model",label:"სურათი 1"}])
  assert.doesNotMatch(JSON.stringify(result),/base64|two.webp|wrong.example|rights|approved/)
})

test("invalid media and ambiguous consents are rejected even if sent directly",async()=>{
  const form=new FormData()
  form.set("mode","upload")
  form.set("photo",new Blob(["not an image"],{type:"image/png"}))
  form.set("rights","yes")
  form.set("analysis","yes")
  await assert.rejects(readPhotos(form),/წაკითხვა/)
  form.append("analysis","no")
  await assert.rejects(readPhotos(form),/გამოყენების/)
  form.set("mode","website")
  await assert.rejects(readPhotos(form))
})
