import assert from "node:assert/strict"
import test from "node:test"
import { videoAllowed } from "../src/application/illustration-reserve"
import type { MovieWork } from "../src/application/weekly-planning/order-types"
import type { PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { allocate, cost, fingerprint, holdsMatch, orderRevision, projection, type ProductionOrder } from "../src/infrastructure/postgres/order-record"

function film(...seconds:number[]):MovieWork {
  const segments = seconds.map(seconds=>({seconds,action:"ფოთოლი ეშვება.",speech:""}))
  return {type:"movie",id:"M1",goal:"ბაღი",references:["I1"],targets:[{postKey:"p1",slot:0},{postKey:"p2",slot:0}],
    concept:JSON.stringify({script:"",onScreenText:[],...(seconds.length?{segments}:{})})}
}

test("each unique film uses generated seconds once, even when split across funds and channels",()=>{
  assert.equal(cost(film()),20)
  assert.equal(cost(film(3)),6)
  assert.equal(cost(film(10)),20)
  assert.equal(cost(film(15,8)),46)
  assert.equal(cost(film(8,6,9)),46)
  for (const bad of [film(2),film(16),film(3.5),film(15,0),{...film(3),concept:"invalid"}])
    assert.throws(()=>cost(bad))
  const start = new Date("2026-12-01T00:00:00Z")
  const funds = [{fund:"allowance",available:20,allowance_start:start},
    {fund:"purchase",available:26,allowance_start:null}]
  const movie=film(15,8)
  assert.throws(()=>allocate([movie],funds.slice(0,1)))
  assert.deepEqual(allocate([movie],funds),[[
    {fund:"allowance",start:start.toISOString(),credits:20},
    {fund:"purchase",start:null,credits:26},
  ]])
  const item={...movie,job:"film",status:"ready" as const,holds:[]}
  const order:ProductionOrder={id:"id",workspace:"w",period:"end",sandbox:false,revision:"1",channels:[],
    state:"done",items:[item],attached:[],estimate:{state:"quote",count:2,total:46,balance:99,lines:[],moves:[],
      blocked:[],reused:1,quoted:"quote",finished:0,units:1,spent:0,media:[]}}
  const view=projection(order)
  assert.equal(view.spent,46)
  assert.equal(view.media.length,2)
  assert.equal(view.media[0]!.url,view.media[1]!.url)
  assert.equal(projection({...order,state:"partial",items:[{...item,status:"failed"}]}).spent,0)
})

test("the actual order amount protects the illustration floor, preserving the legacy default",()=>{
  assert.equal(videoAllowed(70,50),true)
  assert.equal(videoAllowed(69,50),false)
  assert.equal(videoAllowed(56,50,6),true)
  assert.equal(videoAllowed(95,50,46),false)
  assert.equal(videoAllowed(96,50,46),true)
  for(const invalid of [0,NaN,-1,1.25,Infinity])assert.equal(videoAllowed(100,50,invalid),false)
})

test("changing the approved cuts invalidates dispatch even at equal cost",()=>{
  const payload:PostsPayload={outline:null,copies:{},review:null,repairs:0}
  assert.equal(orderRevision(payload,[]),fingerprint([payload.outline,payload.copies,[]]))
  payload.editorial={active:[],briefs:{creative:"",channels:{}},videoPaused:false,first:{},replies:{},
    scripts:{p1:{...JSON.parse(film(15,8).concept),treatment:"ბაღი"}}}
  const before=orderRevision(payload,[])
  payload.editorial.scripts!.p1={...JSON.parse(film(8,15).concept),treatment:"ბაღი"}
  assert.notEqual(orderRevision(payload,[]),before)
  const item={...film(15,8),job:"job",status:"waiting" as const,holds:[{fund:"purchase",start:null,credits:46}]}
  assert.equal(holdsMatch(item),true)
  assert.equal(holdsMatch({...item,concept:film(15,9).concept}),false)
  assert.equal(holdsMatch({...item,concept:"invalid"}),false)
})
