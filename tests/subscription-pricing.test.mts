import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { CREDIT_UNIT_TETRI, IMAGE_CREDITS, MANAGER_EXTRA_CREDITS, VIDEO_10S_CREDITS } from "../src/application/subscriptions/catalog.mjs"
import { Subscription } from "../src/app/cabinet/subscription"
import { SUBSCRIPTION_PLANS, MANAGER_EXTRA_MONTHLY_GEL } from "../src/application/subscriptions/policy"
import { capacity, contractSelection, personal, pilotAnnualQuote, selection, upgradeAmount, type Membership } from "../src/lib/billing/orders"

const plans=[
  ["solo",1,300,249,349],
  ["studio",3,600,599,699],
  ["agency",10,1800,1590,2099],
] as const
const start = Date.parse("2027-04-01T12:00:00+04:00")
const day = 86_400_000
const order = (plan:string, amount:number, period="month"):Membership=>({
  id:"pilot-example",workspace_id:"example",amount,pid:"",url:null,plan,period,
  state:"approved",checked_at:new Date(start),created_at:new Date(start),replaces:null,
  demo_expired_at:null,demo_refund_at:null,demo_renew:true,
  cycle_start:new Date(start),cycle_end:new Date(start+30*day),
  access_plan:plan,access_period:period,next_plan:null,next_period:null,
  merchant_id:"pilot",save_card:false,token_box:null,token_source:null,
  renewal_of:null,refund_requested_at:null,refund_sent_at:null,
})

test("published credit prices and Manager allowance increments share a catalog",()=>{
  assert.equal(CREDIT_UNIT_TETRI,20)
  assert.equal(IMAGE_CREDITS,1)
  assert.equal(VIDEO_10S_CREDITS,30)
  assert.equal(MANAGER_EXTRA_CREDITS,200)
})

test("all six public prices use GEL, checkout uses tetri and both terms share the monthly allowances",()=>{
  for(const [plan,limit,credits,,monthly] of plans){
    assert.equal(capacity(plan),limit)
    assert.equal(SUBSCRIPTION_PLANS[plan].visualCredits,credits)
    for(const period of ["month","year"]){
      const expected=monthly*(period==="month"?1:10)
      assert.equal(selection(plan,period)?.price,expected)
      assert.equal(selection(plan,period)?.amount,100*expected)
      const m=order(plan,expected*100,period)
      assert.equal(contractSelection(m,plan,period)?.price,expected)
    }
  }
  assert.equal(selection("custom","month"),null)
  assert.equal(MANAGER_EXTRA_MONTHLY_GEL,200)
})

test("existing full-price contracts retain renewal and annual conversion rates, including unused days",()=>{
  for(const [plan,,,old,current] of plans){
    for(const monthly of [old,current]){
      const m=order(plan,monthly*100)
      const quote=pilotAnnualQuote(m,start+11.25*day)!
      assert.equal(quote.remaining,19)
      assert.equal(quote.annual,monthly*1000)
      assert.equal(quote.credit,Math.round(monthly*100*19/30))
      assert.equal(quote.amount,monthly*1000-quote.credit)
      assert.equal(contractSelection(m,plan,"month")?.amount,m.amount)
      assert.equal(contractSelection({...m,access_period:"year"},plan,"year")?.amount,quote.annual)
      assert.equal(contractSelection(order(plan,monthly*1000,"year"),plan,"year")?.amount,quote.annual)
    }
    assert.equal(contractSelection(null,plan,"month")?.price,current)
  }
})

test("a change of plan uses the current price less remaining old entitlement, not a prorated receipt as base",()=>{
  const old={...order("solo",24900),merchant_id:"1549901"}
  assert.equal(upgradeAmount(old,{plan:"studio",period:"month"},start+15*day),22500)
  assert.equal(upgradeAmount(old,{plan:"solo",period:"month"},start),null)
  assert.equal(contractSelection(old,"studio","year")?.amount,699000)
  const switched={...order("studio",59900),replaces:"previous"}
  assert.equal(contractSelection(switched,"studio","month")?.amount,69900)
  assert.equal(contractSelection({...old,access_plan:"studio"},"studio","year")?.amount,699000)
  for(const merchant_id of ["bog","grant"]){
    const offer={...old,merchant_id}
    assert.ok(personal(offer))
    assert.equal(pilotAnnualQuote(offer,start),null)
    assert.equal(upgradeAmount(offer,{plan:"studio",period:"month"},start),null)
  }
})

test("cabinet quotes both periods and lets Manager choose extra brand slots",()=>{
  const screen=(period:string,current:Membership|null=null)=>renderToStaticMarkup(createElement(Subscription,{
    readAt:start,current,last:current,pending:null,first:current,count:0,pick:null,query:{period},canStartStudy:true,
  }))
  const month=screen("month"),year=screen("year")
  for(const [,,,,price] of plans){
    assert.match(month,new RegExp(price+" ₾"))
    assert.match(year,new RegExp(price*10+" ₾"))
  }
  assert.match(month,/name="extra"/)
  assert.doesNotMatch(month,/mailto:hello/)
  assert.match(month,/4–9/)
  assert.match(month,/200 ₾/)
  assert.doesNotMatch(month,/plan=custom/)
  const previous=screen("month",order("studio",59900))
  assert.match(previous,/599 ₾/)
  assert.doesNotMatch(previous,/699 ₾/)
})
