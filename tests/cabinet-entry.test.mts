import assert from "node:assert/strict"
import {createRequire,Module} from "node:module"
import {test} from "node:test"
import {createElement,type ReactNode} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {JSDOM} from "jsdom"

test("cabinet entry continues the intended task and scopes work to the selected brand",async t=>{
  const previous={...process.env}
  process.env.UNDA_PAYMENT_MODE="test"
  t.after(()=>{process.env=previous})
  const require=createRequire(import.meta.url)
  const css=require.extensions[".css"]
  require.extensions[".css"]=()=>{}
  t.after(()=>{if(css)require.extensions[".css"]=css;else delete require.extensions[".css"]})
  function replace(name:string,exports:object){
    const filename=require.resolve(name),original=require.cache[filename]
    require.cache[filename]=Object.assign(new Module(filename),{filename,exports,loaded:true})
    t.after(()=>{if(original)require.cache[filename]=original;else delete require.cache[filename]})
  }
  const ready={brandId:"clay",name:"Clay",status:"ready",website:"",result:{}}
  let study:object|null=null,paid=false,selected="clay",pending=false
  const brands=[{id:"clay",name:"Clay"},{id:"ink",name:"Ink"}]
  const shell=({children}:{children:ReactNode})=>children
  replace("next/headers",{cookies:()=>({get:()=>({value:selected})})})
  replace("next/navigation",{redirect:(path:string)=>{throw Error("redirect "+path)}})
  replace("../src/app/_server/sandbox",{verified:()=>({id:"owner",name:"Tester"}),orders:()=>({
    account:()=>({readAt:Date.now(),current:paid?{access_plan:"studio"}:null,pending:pending?{}:null}),first:()=>null
  })})
  replace("../src/app/_server/database",{getDatabasePool:()=>({query:()=>({rows:[]})})})
  replace("../src/app/_server/social-connections",{socialConnectionsAvailable:()=>false})
  replace("../src/app/_server/active-brand",{ACTIVE_BRAND_COOKIE:"selected"})
  replace("../src/app/_server/visitor",{visitor:()=>({browser:"fixture"})})
  replace("../src/app/_server/auth",{})
  replace("../src/lib/billing/workspace",{profiles:()=>paid?brands:[]})
  replace("../src/lib/billing/offers",{myOffer:()=>null})
  replace("../src/lib/preview/store",{getPending:()=>null,homeState:()=>({list:[]})})
  replace("../src/infrastructure/postgres/portrait-store",{portrait:()=>({due:false,evidence:{observed:1}})})
  replace("../src/app/cabinet/portrait",{Portrait:()=>null})
  replace("../src/app/cabinet/website",{WebsiteNote:()=>null})
  replace("../src/app/cabinet/research-studio",{ResearchStudio:()=>null})
  replace("../src/lib/brand/free-study",{canStartStudy:()=>true,getFreeStudy:()=>study})
  replace("../src/application/social-connections/view",{readConnectionAccounts:()=>[]})
  replace("../src/app/cabinet/payment-history",{PaymentHistory:()=>null})
  replace("../src/app/cabinet/frame",{Frame:shell})
  replace("../src/app/cabinet/theme",{CabinetDock:()=>null})
  replace("../src/app/cabinet/overview",{Overview:shell})
  replace("../src/app/cabinet/actions",{CurrentActions:({brand,study}:{brand:string;study:typeof ready|null})=>
    createElement("div",{"data-brand":brand,"data-study":study?.brandId})})
  replace("../src/app/research/study-view",{
    FreeOverview:()=>createElement("div",{id:"free"}),
    StudyView:({section,study}:{section:string;study:typeof ready})=>createElement("div",{"data-section":section},study.name)
  })
  const route=require.resolve("../src/app/cabinet/page.tsx")
  const {default:Cabinet}:typeof import("../src/app/cabinet/page")=require(route)
  t.after(()=>{delete require.cache[route]})
  const render=async(query:Record<string,string>={})=>
    JSDOM.fragment(renderToStaticMarkup(await Cabinet({searchParams:Promise.resolve(query)})))

  await t.test("eligible first visits go straight to research",async()=>{
    await assert.rejects(render(),/redirect \/research$/)
    await assert.rejects(render({tab:"strategy"}),/redirect \/research$/)
  })
  await t.test("deep links and incomplete payments retain checkout even when eligible",async()=>{
    for(const tab of ["overview","subscription"]){
      const page=await render({tab,plan:"solo",period:"year"})
      assert.ok(page.querySelector('a[href="/sandbox?plan=solo&period=year"]'))
    }
    pending=true
    assert.ok((await render()).querySelector('a[href="/sandbox?result=1"]'))
    pending=false
  })
  await t.test("live links go to cabinet and never display a sandbox form if checkout is unavailable",async()=>{
    process.env.UNDA_PAYMENT_MODE="live"
    try{
      const home=await render({tab:"overview",plan:"studio",period:"year",extra:"2"})
      assert.ok(home.querySelector('a[href="/cabinet?tab=subscription&plan=studio&period=year&extra=2"]'))
      const page=await render({tab:"subscription",plan:"studio",period:"year",extra:"2"})
      assert.equal(page.querySelector('a[href*="/sandbox"],form[action*="/sandbox"]'),null)
      assert.match(page.textContent!,/დროებით მიუწვდომელია/)
    }finally{process.env.UNDA_PAYMENT_MODE="test"}
  })
  await t.test("free sections render the saved work without a subscription gate",async()=>{
    study=ready
    for(const tab of ["brand","strategy","week"]){
      const page=await render({tab})
      assert.equal(page.querySelector('[data-section="'+tab+'"]')?.textContent,"Clay")
      assert.equal(page.querySelector('a[href*="tab=subscription"]'),null)
      assert.equal(page.querySelector('a[href*="add=1"]'),null)
    }
  })
  await t.test("site offer is secondary and limited to explicit no-site work in progress",async()=>{
    for(const [status,website,from,show] of [
      ["running","","no-site",true],["running","","",false],["ready","","no-site",false],["running","clay.ge","no-site",false]
    ] as const){
      study={...ready,status,website}
      const page=await render({from})
      assert.ok(page.querySelector("#free"))
      assert.equal(!!page.querySelector('details a[href*="period=year"]'),show)
    }
  })
  await t.test("paid overview passes research only to the matching active brand",async()=>{
    paid=true
    study=ready
    for(const brand of brands){
      selected=brand.id
      const actions=(await render()).querySelector("[data-brand]")
      assert.equal(actions?.getAttribute("data-brand"),brand.id)
      assert.equal(actions?.getAttribute("data-study"),brand.id==="clay"?"clay":null)
    }
  })
  await t.test("one brand with a collapsed profile still offers an empty, separate new-brand form",async()=>{
    paid=true
    study=ready
    selected="clay"
    brands.splice(1)
    const archived={id:"former",name:"Former",archived:true}
    brands.push(archived)
    for(const tab of ["overview","brand"]){
      const page=await render({tab})
      const links=page.querySelectorAll('a[href="/cabinet?tab=brand&add=1#profile"]')
      assert.equal(links.length,1)
      if(tab==="brand"){
        const group=links[0]!.closest("details")
        assert.equal(group?.id,"my-brands")
        assert.equal(group?.open,false)
      } else assert.equal(links[0]!.closest("details"),null)
      assert.match(page.textContent!,/თავისუფალია 2 ადგილი/)
      if(tab==="brand"){
        assert.equal(page.querySelector("#profile")?.hasAttribute("open"),false)
        assert.equal(page.querySelector("#profile input[name=id]")?.getAttribute("value"),"clay")
      }
    }
    const add=await render({tab:"brand",add:"1"})
    assert.equal(add.querySelector('#profile[open] form')?.getAttribute("action"),"/cabinet/brand")
    for(const key of ["id","name","website"])assert.equal(add.querySelector('#profile input[name='+key+']')?.getAttribute("value"),"")
    assert.equal(add.querySelector("#profile textarea")?.textContent,"")
    assert.equal(add.querySelector('#profile button[name=next]')?.getAttribute("value"),"brand")
    assert.equal(add.querySelector('#profile button[name=next]')!.textContent,"ბრენდის დამატება →")
    assert.equal(add.querySelector('a[href*="add=1"]'),null)
    brands.push({id:"ink",name:"Ink"},{id:"paper",name:"Paper"})
    const stale=await render({tab:"brand",add:"1",issue:"create"})
    assert.equal(stale.querySelector('#profile form'),null)
    assert.match(stale.querySelector('#profile [role=status]')!.textContent!,/ყველა ადგილი დაკავებულია/)
    assert.ok(stale.querySelector('a[href*="slots=4"]'))
    assert.ok((await render({tab:"brand",brands:"1"})).querySelector("#my-brands[open]"))
  })
})
