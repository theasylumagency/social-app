import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { Subscription } from "../src/app/cabinet/subscription"
import { BuyCredits } from "../src/app/cabinet/credit-controls"
test("internal pilot uses separate affirmative consent, an actor and no payment card", () => {
  const plans = (pilotActor: string) => JSDOM.fragment(renderToStaticMarkup(createElement(Subscription,{
    readAt:Date.now(),current:null,pending:null,last:null,first:null,count:0,pick:null,query:{},pilotActor,
  })))
  assert.equal(plans("").querySelector("#pilot"),null)
  const form=plans("qa").querySelector("#pilot form")!
  assert.equal(form.getAttribute("action"),"/sandbox/manage")
  assert.equal(form.querySelector('input[name="actor"]')!.getAttribute("value"),"qa")
  assert.ok(!form.querySelector<HTMLInputElement>('input[name="renew"]')!.checked)
  assert.deepEqual(Array.from(form.querySelectorAll("option"),o=>o.value),["solo","studio","agency"])
  const charge=JSDOM.fragment(renderToStaticMarkup(createElement(BuyCredits,{unit:80,max:100,requestId:"test",local:true,canSave:false})))
  assert.equal(charge.querySelector('input[name="save"]'),null)
  assert.match(charge.textContent,/სატესტო კრედიტების დამატება/)
  assert.doesNotMatch(charge.textContent,/ბარათი/)
})

test("the active subscription itself previews an immediate annual conversion, no automatic consent", () => {
  const now=Date.parse("2026-12-24T20:45:00+04:00")
  const current={
    id:"pilot-1",workspace_id:"w",amount:59900,pid:"",url:null,plan:"studio",period:"month",
    state:"approved" as const,checked_at:new Date(now),created_at:new Date(now),replaces:null,
    demo_expired_at:null,demo_refund_at:null,demo_renew:true,
    cycle_start:new Date("2026-12-24T17:30:00+04:00"),cycle_end:new Date("2027-01-24T17:30:00+04:00"),
    access_plan:"studio",access_period:"month",next_plan:null,next_period:null,
    merchant_id:"pilot",save_card:false,token_box:null,token_source:null,
    renewal_of:null,refund_requested_at:null,refund_sent_at:null,
  }
  const screen=(pilotActor:string,period:string,merchant="pilot")=>JSDOM.fragment(renderToStaticMarkup(createElement(Subscription,{
    current:{...current,merchant_id:merchant},readAt:now,pending:null,last:current,first:current,count:1,pick:null,query:{period},pilotActor,
  })))
  const monthly=screen("qa","month")
  const form=monthly.querySelector("#annual form")!
  assert.match(monthly.querySelector("#annual summary")!.textContent,/წლიურზე გადასვლა დღესვე/)
  assert.match(form.textContent,/5990\.00 ₾/)
  assert.match(form.textContent,/−599\.00 ₾/)
  assert.match(form.textContent,/5391\.00 ₾/)
  assert.equal(form.querySelector<HTMLInputElement>('[name="amount"]')?.value,"539100")
  assert.equal(form.querySelector<HTMLInputElement>('[name="through"]')?.value,"2027-12-24")
  assert.equal(form.querySelector<HTMLInputElement>('[name="renew"]')?.checked,false)
  assert.equal(form.querySelector<HTMLInputElement>('[name="actor"]')?.value,"qa")
  assert.equal(form.querySelector<HTMLInputElement>('[name="action"]')?.value,"pilot-year")
  assert.ok(screen("qa","year").querySelector("#annual[open]"))
  assert.equal(screen("","year").querySelector("#annual"),null)
  assert.equal(screen("qa","year","1549901").querySelector("#annual"),null)
})
