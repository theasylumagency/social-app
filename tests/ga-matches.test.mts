import test from "node:test"
import assert from "node:assert/strict"
import {matchGAStreams} from "../src/lib/brand/ga-matches"
import {listStreams,readLinkedStream,GAError,type Stream} from "../src/lib/brand/ga-client"

const tag="G-WXYZ987654",other="G-ABCDEF1234",host="example.org"
const item=(n:number,measurementId=tag):Stream=>({name:"Site",host,property:String(10+n),stream:String(20+n),measurementId})

test("exact match requires one distinct detected tag, one stream and an eligible host",()=>{
  const items=[item(1,other),item(2),item(3,"G-1111111111"),item(4,"G-2222222222")]
  const result=matchGAStreams(host,[],[...items,{...item(5),host:"other.org"}],[tag,tag])
  assert.deepEqual(result.map(s=>s.tagMatch),["different","exact","different","different"])
  assert.deepEqual(result.map(s=>s.stream),["21","22","23","24"])
  assert.deepEqual(matchGAStreams(host,[],items,[]).map(s=>s.tagMatch),Array(4).fill("unknown"))
  assert.equal(matchGAStreams(host,[],items,["GTM-34567"])[1]!.tagMatch,"unknown")
  assert.equal(matchGAStreams(host,[],[{name:"Fallback",host,property:"2",stream:"22"}],[tag])[0]!.tagMatch,"unknown")
})

test("later pages retain prior choices, recompute stale hints, deduplicate and preserve ambiguity",()=>{
  const prev=matchGAStreams(host,[],[item(1),item(2,other)],[tag])
  assert.equal(prev[0]?.tagMatch,"exact")
  assert.deepEqual(matchGAStreams(host,prev,[item(1),item(3)],[tag]).map(s=>s.tagMatch),["multiple","different","multiple"])
  assert.deepEqual(matchGAStreams(host,prev,[],[other]).map(s=>s.tagMatch),["different","exact"])
  assert.deepEqual(matchGAStreams(host,prev,[],[other,tag]).map(s=>s.tagMatch),["multiple","multiple"])
  assert.equal(matchGAStreams(host,[],[item(1)],[tag,other])[0]!.tagMatch,"multiple")
})

test("Google stream parsing keeps only a validated ID and never links a tag on an unrelated host",async t=>{
  const stream=(id:string,code:string,href="https://example.org/path")=>({
    name:"properties/11/dataStreams/"+id,displayName:"Site",type:"WEB_DATA_STREAM",webStreamData:{defaultUri:href,measurementId:code}
  })
  let bad=false
  t.mock.method(globalThis,"fetch",async (url:string,opts:RequestInit)=>{
    assert.equal(new Headers(opts.headers).get("Authorization"),"Bearer test-only")
    if(url.includes("/accountSummaries"))return Response.json({accountSummaries:[{propertySummaries:[{property:"properties/11"}]}]})
    if(url.endsWith("dataStreams/21"))return Response.json(stream("21",tag,bad?"https://other.org":"https://www.example.org"))
    return Response.json({dataStreams:[stream("21",tag),stream("22","not-a-code"),stream("23",tag,"https://other.org")]})
  })
  const result=await listStreams("test-only",host)
  assert.deepEqual(result.items,[item(1),{name:"Site",property:"11",stream:"22",host}])
  assert.deepEqual(await readLinkedStream("test-only",item(1)),item(1))
  bad=true
  await assert.rejects(readLinkedStream("test-only",item(1)),GAError)
})
