import assert from "node:assert/strict"
import test from "node:test"
import { generationPerCredit, recoveryTetri } from "../src/application/admin-console/credit-cost"
import { summarizeImages, type ImageAttempt } from "../src/application/admin-console/image-costs"

const a:ImageAttempt = { model:"gpt-image-2.5-sunburst", day:"2026-12-24", owner:"a", brand:"b", name:"test",
  input:100, output:378, billed:null, rate:2.58488, quality:"medium", aspect:"1:1", delivered:true, debited:true, used:false, sandbox:true }
test("credit cost includes failures, ignores reuse and refuses unknowns and ledger gaps", () => {
  const cost = (...rows:ImageAttempt[]) => generationPerCredit(summarizeImages(rows).all)
  assert.equal(cost(), null)
  assert.equal(cost({...a,rate:null}), null)
  assert.equal(cost(a,{...a,output:null}), null)
  assert.equal(cost(a,{...a,debited:false}), null)
  assert.ok(Math.abs(cost(a)!-0.030605)<0.000001)
  assert.equal(cost(a),cost({...a,used:true}))
  assert.equal(cost(a,{...a,delivered:false,debited:false}),2*cost(a)!)
  assert.equal(cost({...a,billed:"0.02"}),0.02*Number(a.rate))
})
test("no margin, single rounding on pack grossed up for fees, invalid values refused", () => {
  assert.equal(recoveryTetri(0.030605,20,0,0),62)
  assert.equal(recoveryTetri(0.030605,20,0.1,2),73)
  assert.equal(recoveryTetri(0.03,20,0.1,2,0.005),82)
  assert.equal(recoveryTetri(0.07,100,0,0),700)
  assert.equal(recoveryTetri(0.03,20,0,100),null)
  for(const value of [NaN, -1, Infinity]) assert.equal(recoveryTetri(value,5,0,0),null)
  for(const qty of [0,0.1,100001]) assert.equal(recoveryTetri(0.03,qty,0,0),null)
})
