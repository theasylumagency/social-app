import {test} from "node:test"
import assert from "node:assert/strict"
import {createElement} from "react"
import {renderToString} from "react-dom/server"
import {JSDOM} from "jsdom"
import {paymentMode,liveGateway,gatewayFor,isTest} from "../src/lib/billing/payments"
import {bankSelection,planOptions} from "../src/lib/billing/plan-prices"
import {entryPaths,checkoutFields} from "../src/lib/auth/entry"
import {BogPlans} from "../src/app/cabinet/bog-plans"

test("production, sandbox and unavailable provider fail closed independently of legacy cabinet settings",t=>{
  const prod={NODE_ENV:"production",BETTER_AUTH_URL:"https://app.unda.pro",BILLING_MODE:"flitt-sandbox"} as const
  assert.equal(paymentMode(prod),"live")
  assert.equal(paymentMode({...prod,BETTER_AUTH_URL:"https://staging.example.test"}),"off")
  assert.equal(paymentMode({...prod,UNDA_PAYMENT_MODE:"test"}),"test")
  assert.equal(paymentMode({...prod,UNDA_PAYMENT_MODE:"wrong"}),"off")
  const old={...process.env}
  t.after(()=>{process.env=old})
  Object.assign(process.env,{UNDA_PAYMENT_MODE:"live",UNDA_PAYMENT_PROVIDER:"bog",BOG_CLIENT_ID:"fixture",BOG_CLIENT_SECRET:"fixture"})
  assert.equal(liveGateway()?.provider,"bog")
  assert.equal(liveGateway()?.recurring,false)
  process.env.BOG_CLIENT_SECRET=""
  assert.equal(liveGateway(),null)
  process.env.BOG_CLIENT_SECRET="fixture"
  process.env.UNDA_PAYMENT_PROVIDER="tbc"
  assert.equal(liveGateway(),null)
  assert.equal(isTest(),false)
  assert.throws(()=>gatewayFor("constructor"))
  assert.equal(gatewayFor("bog").provider,"bog")
  process.env.UNDA_PAYMENT_MODE="test"
  process.env.UNDA_PAYMENT_PROVIDER="bog"
  assert.equal(liveGateway(),null)
  assert.equal(isTest(),true)
})

test("all site options preserve the exact cabinet selection and amount through login without automatic checkout",()=>{
  const choices=planOptions(1,0,null,Date.now())
  assert.equal(choices.length,18)
  for(const q of choices){
    const url="/cabinet?tab=subscription&plan="+q.plan+"&period="+q.period+(q.extra?"&extra="+q.extra:"")
    assert.deepEqual(entryPaths(url,true),{next:url,newUserNext:url})
    const intent=checkoutFields(new URL(url,"https://app.unda.pro").searchParams)!
    assert.equal(intent.standardPrice*100,q.amount)
    const props={actor:"owner",choices,brand:"",plan:intent.plan,period:intent.period,extra:intent.extra,
      issue:"",active:null,pending:null,discount:false}
    const dom=new JSDOM(renderToString(createElement(BogPlans,props)))
    try {
      const doc=dom.window.document
      const form=doc.querySelector("form")!
      assert.equal(form.method,"post")
      const body=new dom.window.FormData(form)
      assert.deepEqual(bankSelection(body,"owner"),{plan:q.plan,period:q.period,extra:q.extra,amount:q.amount,current:""})
      assert.doesNotMatch(doc.body.textContent!,/Flitt|სატესტო/)
      assert.match(doc.body.textContent!,/ერთჯერადად/)
      assert.doesNotMatch(renderToString(createElement(BogPlans,{...props,available:false})),/<form/)
    } finally {dom.window.close()}
  }
})
