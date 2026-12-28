import test from "node:test"
import assert from "node:assert/strict"
import {createBrandReasoner} from "../src/infrastructure/models/brand-reasoning"
import {MODEL_CALL_MAX_MS,OPERATOR_LEASE_MS} from "../src/infrastructure/models/runtime-policy"
import {discoveryErrorMessage} from "../src/worker/brand-discovery"

test("long research has room to finish under one lease, and a timeout cannot start the same long call twice", async t=>{
  const durations:number[]=[]
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal,"timeout",(ms:number)=>{durations.push(ms);return timeout(ms)})
  const seen:string[]=[]
  const reason=createBrandReasoner(async r=>{seen.push(r.step)},{extendedStudy:true,apiKey:"local-test",fetch:async()=>{
    throw new DOMException("time expired","TimeoutError")
  }})
  for(const step of ["buyer_decision","presentation"]){
    await assert.rejects(reason({step,version:"test",prompt:"",schema:{type:"object"},input:{}}),e=>discoveryErrorMessage(e).includes("დროულად"))
  }
  assert.deepEqual(seen,["buyer_decision","presentation"])
  assert.deepEqual(durations,[420000,420000])
  assert.ok(420000<MODEL_CALL_MAX_MS&&MODEL_CALL_MAX_MS<OPERATOR_LEASE_MS)
})
