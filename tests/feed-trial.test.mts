import { test } from "node:test"
import assert from "node:assert/strict"
import { planFeedTrial, type FeedBasis, type FeedRequest } from "../src/application/weekly-planning/feed-trial"
import type { FeedStory } from "../src/blueprints/social/weekly-planning/feed-trial"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"

const source: FeedBasis & {ownerId:string}={
  name:"მაგალითი",week:"2027-01-04",channels:["facebook","instagram"],videoPaused:false,
  research:{facts:["მინდორი"]},context:{facebook:"fb-only",instagram:"ig-only"},ownerId:"private-owner"
}
function story(day:number,mark:string):FeedStory {
  return {day,title:"internal-title",format:"reel",caption:"",frames:[mark+day],keep:"must-keep",sound:"ფეხის ხმა",needs:"ask-permission"}
}
function simulate(calls:BrandModelCall[]):FeedRequest {
  return async (_role,call)=>{
    calls.push(call)
    const [,,arm]=call.step.split("_")
    const {channel}=call.input as {channel:string}
    if(call.step.endsWith("_strategy"))return {
      strategy:{audience:"ოჯახი",attention:"მეზობლები",promise:channel,otherChannels:"სხვა",signal:"წილი",uncertainty:"არ ვიცით"},
      intent:{first:"intent-"+channel,next:"ორი"},observations:["ღობე"],
    }
    if(call.step.endsWith("_draft"))return {sketches:Array.from({length:8},(_,i)=>arm+"-sketch-"+i)}
    if(call.step.endsWith("_page"))return {posts:[13,3,2,7,8,10].map(day=>story(day,channel+arm)),whyReturn:"private-why"}
    if(call.step.endsWith("_review"))return {note:"director"}
    return {keys:["A4","B2"],fresh:[story(3,"fresh")],whyReturn:"ახალი კადრები"}
  }
}
test("reader outcomes reach one team only, each director sees the anonymous feeds, selected shots are kept intact",async()=>{
  const calls:BrandModelCall[]=[]
  const pages=await planFeedTrial(source,simulate(calls),"briefed")
  assert.equal(calls.length,14)
  for(const {input,step} of calls){
    const data=JSON.stringify(input)
    const channel=step.split("_")[1]
    assert.doesNotMatch(data,/private-owner/)
    assert.doesNotMatch(data,channel==="facebook"?/ig-only|intent-instagram/:/fb-only|intent-facebook/)
    assert.equal(data.includes("intent-"+channel),step.includes("_briefed_"))
    if(step.includes("_open_"))assert.doesNotMatch(data,/briefed-sketch/)
    if(step.includes("_briefed_"))assert.doesNotMatch(data,/open-sketch/)
    if(step.endsWith("_review")){
      assert.match(data,/A6.*B6/)
      assert.doesNotMatch(data,/private-why|must-keep|internal-title|ask-permission|sketch|intent-/)
    }
  }
  for(const page of pages){
    assert.deepEqual(page.selection.posts,[story(3,page.channel+"open"),story(3,"fresh"),story(8,page.channel+"briefed")])
    assert.equal(page.director,"director")
    assert.deepEqual(page.open.posts.map(p=>p.day),[2,3,7,8,10,13])
  }
})
test("invalid channel scopes make zero calls, proposals cannot add unsupported formats, duplicate posts or a publication flag",async()=>{
  const calls:BrandModelCall[]=[]
  for(const channels of [[],["facebook","facebook"]] as FeedBasis["channels"][]){
    await assert.rejects(planFeedTrial({...source,channels},simulate(calls),"open"),/TRIAL_SCOPE/)
  }
  assert.equal(calls.length,0)
  const draft=simulate(calls)
  await assert.rejects(planFeedTrial({...source,channels:["instagram"],videoPaused:true},draft,"open"),/TRIAL_CONTRACT/)
  const call=calls.find(c=>c.step==="feed_instagram_open_page")!
  const sample=await draft("author",call) as {posts:FeedStory[]}
  sample.posts=sample.posts.map(s=>({...s,format:"image",sound:null}))
  const errors=(v:unknown)=>call.validate!(v).length
  assert.equal(errors(sample),0)
  assert.ok(errors({...sample,published:true}))
  for (const invalid of [{day:0},{day:1.2},{format:"text"},{frames:[]},{day:3},{sound:"ხმა"}]) {
    assert.ok(errors({...sample,posts:[{...sample.posts[0],...invalid},...sample.posts.slice(1)]}))
  }
  await assert.rejects(planFeedTrial(source,async(r,c)=>c.step.endsWith("_selection")?
    {keys:["A1","A1"],fresh:[],whyReturn:"ორი"}:draft(r,c),"open"),/TRIAL_CONTRACT/)
})
