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
