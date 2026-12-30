import test from "node:test"
import assert from "node:assert/strict"
import type {Pool} from "pg"
import {replayResponse} from "../src/experiments/replay-view"

test("private replay never accepts a different viewer, expired link, revoked profile or a mismatched source",async t=>{
  const original=process.env.BILLING_MODE
  process.env.BILLING_MODE="flitt-sandbox"
  t.after(()=>{if(original===undefined)delete process.env.BILLING_MODE;else process.env.BILLING_MODE=original})
  const item={ownerId:"o",brandId:"b",runId:"r",week:"2026-12-28",until:Date.now()+300000,html:"<p>test</p>"}
  let reads=0,valid=true,profile=true
  const db=()=>({query:async(sql:string,args:string[])=>{
    assert.match(sql,/^SELECT /)
    if(sql.includes("weekly_planning_runs")){
      assert.deepEqual(args,["o","b","r",item.week])
      return {rowCount:valid?1:0}
    }
    assert.deepEqual(args,["o","b"])
    return {rows:profile?[{}]:[]}
  }}) as unknown as Pool
  const read=async()=>{reads++;return JSON.stringify(item)}
  assert.equal((await replayResponse(undefined,db,read)).status,404)
  assert.equal(reads,0)
  assert.equal((await replayResponse("other",db,read)).status,404)
  assert.equal((await replayResponse("o",db,async()=>JSON.stringify({...item,until:1}))).status,404)
  profile=false
  assert.equal((await replayResponse("o",db,read)).status,404)
  valid=false;profile=true
  assert.equal((await replayResponse("o",db,read)).status,404)
  valid=true
  const response=await replayResponse("o",db,read)
  assert.equal(await response.text(),item.html)
  assert.match(response.headers.get("content-security-policy")!,/default-src 'none'/)
  assert.match(response.headers.get("cache-control")!,/no-store/)
})

test("the cabinet report alias uses the same authenticated, fixed-file GET and fails closed if unavailable",async()=>{
  const {readFile}=await import("node:fs/promises")
  const route=await readFile(new URL("../src/app/cabinet/brand/route.ts",import.meta.url),"utf8")
  assert.match(route,/import \{GET as weeklyExperiment\} from "\.\.\/experiment\/route"/)
  assert.match(route,/if\(params\.get\("weeklyExperiment"\)==="1" && params\.size===1\)return weeklyExperiment\(\)/)
  const db=()=>{throw Error("No database lookup before a valid result")}
  for(const read of [async()=>"{}",async()=>"{",async()=>{throw Error("No report")}]){
    const result=await replayResponse("viewer",db,read)
    assert.equal(result.status,404)
    assert.equal(await result.text(),"")
    assert.match(result.headers.get("cache-control")!,/no-store/)
  }
})
