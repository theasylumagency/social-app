import assert from "node:assert/strict"
import test from "node:test"
import { movieResponse } from "../src/infrastructure/web/reel-video"

// Offset the private clip into a larger allocation to catch accidental disclosure
// of unrelated bytes if a view is replaced with its underlying ArrayBuffer.
const film=Buffer.from([44,0,1,2,3,128,255,4,5,6,7,54]).subarray(1,-1)
function playback(range?:string,method="GET"){
  const request=new Request("https://app.unda.pro/cabinet/brand?reel=video",{
    method,headers:range===undefined?{}:{Range:range},
  })
  const response=movieResponse(request,film)
  const headers=response.headers
  assert.equal(headers.get("Content-Type"),"video/mp4")
  assert.equal(headers.get("Cache-Control"),"private, no-store")
  assert.equal(headers.get("Cross-Origin-Resource-Policy"),"same-origin")
  assert.equal(headers.get("Content-Disposition"),"inline")
  assert.equal(headers.get("Accept-Ranges"),"bytes")
  assert.equal(headers.get("X-Content-Type-Options"),"nosniff")
  return response
}

test("private playback returns exactly the selected film",async()=>{
  const full=playback()
  assert.equal(full.status,200)
  assert.equal(full.headers.get("content-length"),"10")
  assert.equal(full.headers.get("content-range"),null)
  assert.deepEqual(Buffer.from(await full.arrayBuffer()),film)
})

test("MP4 seeks support inclusive, open-ended, clamped and suffix byte ranges",async()=>{
  for(const [range,start,end] of [
    ["bytes=0-1",0,1],["bytes=4-5",4,5],["bytes=9-9",9,9],["bytes=0-",0,9],
    ["bytes=4-",4,9],["bytes=7-50",7,9],["bytes=-1",9,9],["bytes=-4",6,9],["bytes=-50",0,9],
  ] as const){
    const res=playback(range)
    assert.equal(res.status,206,range)
    assert.equal(res.headers.get("Content-Range"),`bytes ${start}-${end}/10`,range)
    assert.equal(res.headers.get("Content-Length"),String(end-start+1),range)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),film.subarray(start,end+1),range)
  }
})

test("malformed, multiple and unsatisfiable ranges disclose no movie bytes",()=>{
  for(const range of [
    "","frames=0-1","bytes=-","bytes=10-","bytes=12-24","bytes=5-4","bytes=-0",
    "bytes=0-0,4-5","bytes=1.5-2","bytes=0-1x","bytes=999999999999999999999999-",
  ]){
    const res=playback(range)
    assert.equal(res.status,416,range)
    assert.equal(res.headers.get("Content-Range"),"bytes */10",range)
    assert.equal(res.body,null,range)
  }
})

test("HEAD reports matching playback metadata without streaming the video",()=>{
  for(const range of [undefined,"bytes=0-1","bytes=5-","bytes=-3","bytes=12-"]){
    const head=playback(range,"HEAD"),get=playback(range)
    assert.equal(head.status,get.status)
    assert.deepEqual([...head.headers],[...get.headers])
    assert.equal(head.body,null)
  }
})
