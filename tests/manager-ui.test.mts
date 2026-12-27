import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Subscription,checkout } from "../src/app/cabinet/subscription"
import { BrandSlots, brandEditorMode } from "../src/app/cabinet/brand-slots"
import { brandLimit, contractSelection, selection, upgradeAmount, changeQuote, nextExtra, type Membership } from "../src/lib/billing/orders"

const day=86400000, start=Date.parse("2026-11-01T12:00:00+04:00")
const at=start+15*day
const make=(fields:Partial<Membership>={}):Membership=>({
  id:"pilot-sample",workspace_id:"w",amount:69900,pid:"",url:null,plan:"studio",period:"month",
  state:"approved",checked_at:new Date(start),created_at:new Date(start),replaces:null,
  demo_expired_at:null,demo_refund_at:null,demo_renew:true,
  cycle_start:new Date(start),cycle_end:new Date(start+30*day),
  access_plan:"studio",access_period:"month",next_plan:null,next_period:null,
  manager_extra:0,next_manager_extra:null,manager_base:699,
  merchant_id:"pilot",save_card:false,token_box:null,token_source:null,
  renewal_of:null,refund_requested_at:null,refund_sent_at:null,...fields
})
const view=(m:Membership,slots:number,count=3)=>renderToStaticMarkup(createElement(Subscription,{
  current:m,readAt:at,last:m,first:m,pending:null,count,pick:null,query:{slots:String(slots)},pilotActor:"operator"
}))

test("Manager starts at three and ends at nine. Single, Agency and personal grants cannot consume the slot path",()=>{
  for(const n of [0,1,2,3,4,5,6])for(const period of ["month","year"]){
    const q=selection("studio",period,n)!
    assert.equal(q.price,(699+200*n)*(period==="month"?1:10))
    assert.equal(q.credits,600+n*200)
    assert.equal(checkout(q),"/sandbox?plan=studio&period="+period+(n?"&extra="+n:""))
  }
  for(const invalid of [-1,7,1.1,"+1","01","1e0",true,{},["1"]])assert.equal(selection("studio","year",invalid),null)
  for(const plan of ["agency","solo","custom"])assert.equal(selection(plan,"month",1),null)
  for(const merchant_id of ["bog","grant"]){
    const m=make({merchant_id})
    assert.equal(changeQuote(m,selection("studio","month",1)!,at),null)
    assert.doesNotMatch(view(m,4),/id="manager-seats"/)
  }
})

test("subscription distinguishes post cadence and shared media credits, including the pilot video rate",()=>{
  for (const period of ["month","year"]) {
    const html=renderToStaticMarkup(createElement(Subscription,{
      current:null,readAt:at,last:null,first:null,pending:null,count:0,pick:null,query:{period},pilotActor:""
    }))
    assert.match(html,/ერთი პოსტი დაგჭირდებათ თუ მთელი სერია, პაკეტის ფასი უცვლელია/)
    assert.match(html,/1 ილუსტრაცია — 1 კრედიტი · 10-წამიანი ვიდეო — 30 კრედიტი/)
    assert.match(html,/300 კრედიტი 8 ათწამიან ვიდეოსა და 60 ილუსტრაციას/)
    assert.match(html,/ვიდეოსთვის კრედიტები ავტომატურად არ ჩამოიჭრება/)
    assert.match(html,/კრედიტები ყველა ბრენდისთვის საერთოა/)
    assert.match(html,/დამატებითი კრედიტის სატესტო ფასი — 0,20 ₾/)
    assert.doesNotMatch(html,/გრაფიკული კრედიტ|0[,.]80 ₾/)
    for (const n of [300,600,1800]) assert.ok(html.includes("<strong>"+n+"</strong> კრედიტი თვეში"))
  }
  const expanded=view(make(),4)
  assert.match(expanded,/200 საერთო კრედიტს თვეში/)
  assert.match(expanded,/საერთო კრედიტები თვეში<\/span><strong>800<\/strong>/)
})

test("Manager shows the confirmed charge, never automatically enables pilot renewal and keeps real checkout separate",()=>{
  const m=make()
  const html=view(m,4)
  assert.match(html,/value="pilot-slots"/)
  assert.match(html,/name="amount" value="10000"/)
  assert.match(html,/899 ₾/)
  assert.match(html,/15 დღე 30 დღიდან/)
  assert.doesNotMatch(html,/checked=""/)
  assert.match(view(make({merchant_id:"1549901"}),4),/href="\/sandbox\?plan=studio&amp;period=month&amp;extra=1"/)
  assert.match(view(make({manager_extra:6}),10,9),/Agency-ზე გადასვლის დადასტურება/)
  assert.doesNotMatch(view(make({manager_extra:1}),3,4),/value="reduce"/)
  assert.match(view(make({manager_extra:1}),3,3),/value="reduce"/)
  const reduced=make({manager_extra:2,next_manager_extra:0,next_plan:"studio",next_period:"month"})
  assert.equal(nextExtra(reduced),0)
  const schedule=view(reduced,3)
  assert.match(schedule,/value="undo"/)
  assert.doesNotMatch(schedule,/value="pilot-slots"|value="reduce"/)
  assert.match(schedule,/699 ₾/)
  assert.match(schedule,/1099 ₾/)
})

test("a protected base survives a prorated charge, cancellation and conversion. Annual plans use actual day counts",()=>{
  const m=make({merchant_id:"1549901",manager_base:null,amount:59900})
  const choice=selection("studio","month",1)!
  assert.equal(upgradeAmount(m,choice,at),10000)
  assert.equal(contractSelection(m,"studio","month",1)?.price,799)
  const renewed=make({manager_base:599,manager_extra:1,replaces:"old",amount:10000})
  assert.equal(contractSelection(renewed,"studio","year")?.price,7990)
  assert.equal(contractSelection(renewed,"studio","month",0)?.price,599)
  const annual=make({access_period:"year",cycle_end:new Date(start+365*day)})
  assert.equal(changeQuote(annual,{plan:"studio",period:"year",extra:1},at)?.amount,Math.round(200000*350/365))
  assert.equal(changeQuote(annual,choice,at),null)
  assert.equal(changeQuote(m,choice,+m.cycle_end),null)
  assert.equal(upgradeAmount(m,choice,+m.cycle_end-10*60000),null)
})

test("a pilot who selects six brands keeps that price through the final activation form",()=>{
  const pick=selection("studio","month",3)!
  const html=renderToStaticMarkup(createElement(Subscription,{
    current:null,readAt:at,last:null,first:null,pending:null,count:0,pick,query:{period:"month"},pilotActor:"operator"
  }))
  assert.match(html,/name="extra" value="3"/)
  assert.match(html,/1299 ₾/)
  assert.match(html,/plan=studio&amp;period=month&amp;extra=3#pilot/)
})

const slots=(m:Membership,count:number,tab:"overview"|"brand"|"subscription",adding=false,pending=false)=>
  renderToStaticMarkup(createElement(BrandSlots,{membership:m,count,tab,adding,pending}))
const createLink=/href="\/cabinet\?tab=brand&amp;add=1#profile"/g

test("the first active brand leaves a visible create action on both pages and on the subscribed plan",()=>{
  for(const m of [make(),make({merchant_id:"grant"}),make({merchant_id:"bog"}),
    make({access_plan:"agency",plan:"agency"}),make({manager_extra:1})]){
    const limit=brandLimit(m)
    for(const n of [1,limit-1]) {
      for(const html of [slots(m,n,"overview"),slots(m,n,"brand"),view(m,0,n)]){
        assert.equal(html.match(createLink)?.length,1)
        assert.ok(html.includes("თავისუფალია "+(limit-n)+" ადგილი"))
      }
      assert.equal(brandEditorMode(true,n,limit),"create")
      assert.equal(brandEditorMode(false,n,limit),"edit")
      assert.equal(slots(m,n,"brand",true),"")
    }
    assert.equal(brandEditorMode(true,limit,limit),"full")
    assert.equal(brandEditorMode(false,limit,limit),"edit")
    assert.equal(slots(m,limit,"overview"),"")
    assert.doesNotMatch(slots(m,limit,"brand"),createLink)
    assert.doesNotMatch(view(m,0,limit),createLink)
  }
})

test("first-brand setup is not duplicated and a stale add URL never edits the active brand",()=>{
  assert.equal(brandEditorMode(false,0,3),"create")
  assert.equal(slots(make(),0,"overview"),"")
  const single=make({plan:"solo",access_plan:"solo"})
  assert.equal(slots(single,1,"brand"),"")
  assert.equal(brandEditorMode(true,1,brandLimit(single)),"full")
  for(const [m,n] of [[single,1],[make({access_plan:"agency"}),10],[make({merchant_id:"grant"}),3]] as const){
    const full=slots(m,n,"brand",true)
    assert.match(full,/ყველა ადგილი დაკავებულია/)
    assert.match(full,/brands=1#my-brands/)
    assert.doesNotMatch(full,/add=1|manager-seats/)
  }
})

test("extra paid places, pending checkout and scheduled reduction stay separate from creating a brand",()=>{
  assert.match(slots(make(),3,"brand"),/slots=4#manager-seats/)
  assert.match(slots(make({manager_extra:6}),9,"brand"),/slots=10#manager-seats/)
  const pending=slots(make(),3,"brand",false,true)
  assert.match(pending,/გადახდის ნახვა/)
  assert.doesNotMatch(pending,/slots=|add=1/)
  const reduced=make({manager_extra:2,next_manager_extra:0,next_plan:"studio",next_period:"month"})
  assert.equal(brandLimit(reduced),3)
  assert.match(slots(reduced,2,"overview"),/თავისუფალია 1 ადგილი/)
  assert.match(slots(reduced,3,"brand",true),/დაგეგმილი ცვლილების ნახვა/)
  assert.doesNotMatch(slots(reduced,3,"brand",true),/slots=|add=1/)
  assert.doesNotMatch(view(reduced,0,3),createLink)
})
