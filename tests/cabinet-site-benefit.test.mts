import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { Subscription } from "../src/app/cabinet/subscription"
import { SiteBenefit } from "../src/app/cabinet/site-benefit"
import type { Membership } from "../src/lib/billing/orders"

const start=new Date("2026-12-15T00:00Z")
function account(plan:string,period:string):Membership{
  return {id:"sample",workspace_id:"workspace",state:"approved",plan,period,amount:0,pid:"test",url:null,
    access_plan:plan,access_period:period,cycle_start:start,cycle_end:new Date("2027-01-15T00:00Z"),
    demo_renew:false,demo_expired_at:null,demo_refund_at:null,checked_at:start,created_at:start,replaces:null,
    next_plan:null,next_period:null,merchant_id:"test",save_card:false,token_box:null,token_source:null,
    renewal_of:null,refund_requested_at:null,refund_sent_at:null}
}
function screen(period:string,current:Membership|null=null,count=1){
  return JSDOM.fragment(renderToStaticMarkup(createElement(Subscription,{
    current,count,query:{period},readAt:start.getTime(),last:null,pending:null,first:null,pick:null
  })))
}

test("the annual comparison reserves site creation for Single without changing the checkout choices",()=>{
  for(const period of ["month","year"]){
    const view=screen(period)
    const links=Array.from(view.querySelectorAll(".plan-options article:not([data-plan=free]) a"),a=>a.getAttribute("href"))
    assert.deepEqual(links,["solo","studio","agency"].map(p=>"/sandbox?plan="+p+"&period="+period))
    assert.equal(view.querySelector(".site-benefit")!.getAttribute("data-period"),period)
    assert.match(view.querySelector(".site-benefit summary")!.textContent,/მხოლოდ მონაცემების წაკითხვის უფლებას/)
    assert.doesNotMatch(view.querySelector(".site-benefit")!.textContent,/გაფრთხილება|სატესტო სიაში|ჯერ არ დაუდასტურებია/)
    assert.match(view.querySelector(".site-benefit tbody tr:nth-child(2)")!.textContent,/ანალიტიკის გამართვაში დახმარება/)
    const included=Array.from(view.querySelectorAll(".site-benefit tbody tr"),r=>
      Array.from(r.querySelectorAll("td"),cell=>cell.textContent))
    assert.deepEqual(included,[["ყველა ფასიანი","ყველა ფასიანი"],["ყველა ფასიანი","ყველა ფასიანი"],["არა","Single"],["არა","Single"]])
    const plans=view.querySelectorAll(".plan-options article:not([data-plan=free])")
    if(period==="year"){
      assert.match(plans[0]!.textContent,/საიტი და ჰოსტინგი შედის/)
      for(const i of [1,2])assert.match(plans[i]!.textContent,/ცალკე შეთანხმებით/)
    }
  }
})

test("only the current annual Single grants a shortcut, even when browsing or scheduling a different period",()=>{
  const link=(current:Membership|null,count=1,period="year")=>
    screen(period,current,count).querySelector(".cab-focus a[href*='#website'],.cab-focus a[href*='#profile']")?.getAttribute("href")
  const year=account("solo","year")
  assert.equal(link(year,1,"month"),"/cabinet?tab=connections#website")
  assert.equal(link(year,0),"/cabinet?tab=brand#profile")
  assert.equal(link({...year,refund_requested_at:start}),undefined)
  assert.equal(link({...account("solo","month"),next_plan:"solo",next_period:"year"}),undefined)
  assert.equal(link(account("studio","year")),undefined)
  assert.equal(link(account("agency","year")),undefined)
  assert.equal(link(null),undefined)
})

test("checkout describes the selected offer without triggering site work or adding a payment action",()=>{
  for(const checkoutPlan of ["solo","studio","agency"])for(const period of ["month","year"]){
    const info=JSDOM.fragment(renderToStaticMarkup(createElement(SiteBenefit,{period,checkoutPlan})))
    assert.match(info.textContent!,/მხოლოდ მონაცემების წაკითხვის/)
    assert.doesNotMatch(info.textContent!,/გაფრთხილება|სატესტო სიაში|ჯერ არ დაუდასტურებია/)
    assert.match(info.textContent!,/გამართვაში (ყველა ფასიან ტარიფზე დაგეხმარებით|დახმარება)/)
    assert.equal(info.querySelector("form,button,input,a"),null)
    if(checkoutPlan==="solo"&&period==="year"){
      assert.match(info.textContent!,/ერთ საინფორმაციო ვებსაიტს/)
      assert.match(info.textContent!,/დომენის საფასურს ცალკე იხდი/)
      assert.match(info.textContent!,/საიტი შენ გეკუთვნის/)
      assert.match(info.textContent!,/გამოქვეყნებამდე შენს თანხმობას დაველოდებით/)
      assert.doesNotMatch(info.textContent!,/სატესტო გადახდა/)
    }else assert.doesNotMatch(info.textContent!,/უფასოდ/)
  }
})
