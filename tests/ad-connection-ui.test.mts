import assert from "node:assert/strict"
import test from "node:test"
import {JSDOM} from "jsdom"
import {createElement,type ComponentProps} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {AdAccountCheck} from "../src/app/workspace/connections-client"

type Panel=ComponentProps<typeof AdAccountCheck>["panel"]
const grant={href:"/api/meta/trial?panel=ads&brand=demo",csrf:"test-csrf",
  billing:"https://business.facebook.com/latest/billing_hub?business_id=42",
  settings:"https://business.facebook.com/latest/settings/ad_accounts/?business_id=42"}
const account={name:"Demo <b>shop</b>",last:"1111",currency:"GEL",timezone:"Asia/Tbilisi",active:true}
const other={...account,name:"Other",last:"2222"}
const check={kind:"matched" as const,count:2,sample:[account,other]}
const choices=[{...account,proof:"proof-one"},{...other,proof:"proof-two"}]
const linked={...account,unlink:"proof-disconnect",verifiedAt:"2026-01-01T07:15:00Z"}

function render(panel:Partial<Panel>,disabled=false){
  return JSDOM.fragment(renderToStaticMarkup(createElement(AdAccountCheck,{
    panel:{...grant,check:null,...panel},page:"Demo",disabled,busy:false,
    start(){throw Error("unexpected automatic connection")}
  })))
}
function assertForm(form:HTMLFormElement,action:string,proof:string){
  assert.equal(form.method,"post")
  assert.equal(form.getAttribute("action"),grant.href)
  const fields=Array.from(form.querySelectorAll("input"))
  assert.ok(fields.every(i=>i.type==="hidden"))
  assert.deepEqual(fields.map(i=>[i.name,i.value]),[["action",action],["csrf",grant.csrf],["proof",proof]])
  assert.equal(form.querySelectorAll('button[type="submit"]').length,1)
}

test("each active account requires its own explicit signed choice",()=>{
  const ui=render({check,choices})
  const forms=ui.querySelectorAll("form")
  assert.equal(forms.length,2)
  assertForm(forms[0]!,"ads_link","proof-one")
  assertForm(forms[1]!,"ads_link","proof-two")
  assert.match(forms[0]!.querySelector("button")!.getAttribute("aria-label")!,/…1111/)
  assert.match(forms[1]!.querySelector("button")!.getAttribute("aria-label")!,/…2222/)
  assert.equal(ui.querySelector("b"),null)
  assert.match(ui.textContent!,/Demo <b>shop<\/b> · …1111/)
  assert.match(ui.textContent!,/შენს არჩევანს შეინახავს/)
  assert.match(ui.textContent!,/მხოლოდ მონაცემების ნახვას/)
  assert.match(ui.textContent!,/თანხა არ დაიხარჯება/)
  assert.equal(render({check,choices},true).querySelectorAll("button:enabled").length,0)
})

test("preview receipts, inactive, unsigned, stale and unverified choices cannot connect",()=>{
  const preview=render({check})
  assert.equal(preview.querySelectorAll("li").length,2)
  assert.equal(preview.querySelector("form"),null)
  assert.match(preview.textContent!,/ჯერ არ დაგვიკავშირებია/)
  const inactive=render({check:{...check,count:1,sample:[{...account,active:false}]}})
  assert.equal(inactive.querySelector("form"),null)
  assert.match(inactive.textContent!,/არცერთი არ არის აქტიური/)
  const partial=render({check:{...check,partial:true},choices:[choices[0]!,{...choices[1]!,active:false}]})
  assert.match(partial.textContent!,/სრული სია ვერ მივიღეთ/)
  assert.equal(partial.querySelectorAll("form").length,1)
  assertForm(partial.querySelector("form")!,"ads_link","proof-one")
  assert.equal(partial.querySelector('input[value="proof-two"]'),null)
  assert.equal(render({check,choices:[{...account,proof:""}]}).querySelector("form"),null)
  assert.equal(render({check,choices,notice:"stale"}).querySelector("form"),null)
  for(const kind of ["expired","failed","different","portfolioAccess","unknown"] as const){
    assert.equal(render({check:{kind},choices}).querySelector("form"),null)
  }
})

test("a saved account shows a masked receipt, Meta settings and a separate disconnect confirmation",()=>{
  const ui=render({linked,notice:"saved"})
  assert.match(ui.textContent!,/სარეკლამო ანგარიში შევინახეთ/)
  assert.match(ui.textContent!,/…1111/)
  assert.match(ui.textContent!,/GEL · Asia\/Tbilisi/)
  assert.equal(ui.querySelector("time")!.getAttribute("datetime"),linked.verifiedAt)
  assert.match(ui.querySelector("time")!.textContent!,/11:15/)
  assert.match(ui.textContent!,/გადახდის მეთოდს Meta-ში მართავ/)
  assert.match(ui.textContent!,/თანხის ხარჯვის უფლებას არ აძლევს/)
  const settings=ui.querySelector<HTMLAnchorElement>("details a")!
  assert.equal(settings.href,grant.settings)
  assert.equal(settings.target,"_blank")
  assert.equal(settings.rel,"noopener noreferrer")
  assert.match(ui.querySelector('.social-actions button[type="button"]')!.textContent!,/ანგარიშის გადამოწმება/)
  assert.equal(ui.querySelectorAll("form").length,1)
  assert.equal(ui.querySelector("details button")!.getAttribute("type"),"button")
  const dialog=ui.querySelector("dialog")!
  assert.equal(dialog.hasAttribute("open"),false)
  assert.match(dialog.textContent!,/მხოლოდ ამ ბრენდის/)
  assert.match(dialog.textContent!,/Facebook-ის გვერდი დაკავშირებული დარჩება/)
  assert.ok(dialog.querySelector('button[type="button"]'))
  assertForm(dialog.querySelector("form")!,"ads_unlink",linked.unlink)
})

test("rechecking never substitutes a new choice or claims an unverified success",()=>{
  const changed=render({linked,check,choices,notice:"changed"})
  assert.match(changed.textContent!,/აქტიურ ანგარიშებს შორის აღარ ჩანს/)
  assert.doesNotMatch(changed.textContent!,/…2222|Meta-მ დაადასტურა/)
  assert.equal(changed.querySelector(".social-success"),null)
  assert.equal(changed.querySelector('input[value="ads_link"]'),null)
  for(const failure of [{check:{kind:"failed"}},{check:{kind:"permissions"}},{notice:"unavailable"}] as const){
    const ui=render({linked,...failure})
    assert.match(ui.textContent!,/…1111/)
    assert.doesNotMatch(ui.textContent!,/Meta-მ დაადასტურა/)
    assert.equal(ui.querySelector(".social-success"),null)
    assert.match(ui.querySelector('[role="status"]')!.textContent!,/ვერ/)
    assertForm(ui.querySelector("form")!,"ads_unlink",linked.unlink)
  }
  assert.match(render({linked,notice:"verified"}).textContent!,/Meta-მ დაადასტურა/)
  const removed=render({notice:"removed"})
  assert.match(removed.textContent!,/Facebook-ის გვერდი ისევ დაკავშირებულია/)
  assert.equal(removed.querySelector("form"),null)
})

test("the optional setup guide is collapsed initially and a verified empty portfolio leads to Meta then recheck",()=>{
  const intro=render({})
  assert.ok(intro.querySelector("details.social-help:not([open])"))
  assert.match(intro.querySelector("details")!.textContent!,/Create a new ad account/)
  assert.equal(intro.querySelector("details a")!.getAttribute("href"),grant.settings)
  assert.equal(intro.querySelector("a.social-primary"),null)
  assert.equal(intro.querySelector("form"),null)
  const ui=render({check:{kind:"portfolioEmpty"}})
  assert.match(ui.textContent!,/ჯერ წვდომა გადაამოწმე/)
  assert.match(ui.textContent!,/Add.+Create a new ad account/)
  assert.match(ui.textContent!,/ვალუტა და დროის სარტყელი/)
  assert.match(ui.textContent!,/პორტფელიდან ვეღარ ამოიღებ/)
  assert.match(ui.textContent!,/დაბრუნდი ამ ჩანართში/)
  const action=ui.querySelector("a.social-primary")!
  assert.equal(action.getAttribute("href"),grant.settings)
  assert.equal(action.getAttribute("target"),"_blank")
  assert.equal(action.getAttribute("rel"),"noopener noreferrer")
  assert.equal(ui.querySelectorAll("a").length,1)
  assert.match(ui.querySelector('button[type="button"]')!.textContent!,/ხელახლა შემოწმება/)
  assert.equal(ui.querySelector("form"),null)
})

test("only a connected account directs users to that portfolio's billing page and never claims card readiness",()=>{
  for(const notice of ["saved","verified",null] as const){
    const ui=render({linked,notice})
    const billing=ui.querySelector("a.social-primary")!
    assert.equal(billing.getAttribute("href"),grant.billing)
    assert.equal(billing.getAttribute("target"),"_blank")
    assert.equal(billing.getAttribute("rel"),"noopener noreferrer")
    assert.match(billing.textContent!,/გადახდის მეთოდი Meta-ში/)
    assert.match(ui.querySelector(".ad-guide")!.textContent!,/Demo <b>shop<\/b>.*…1111.*Add payment method/)
    assert.match(ui.textContent!,/UNDA ბარათის სტატუსს არ ამოწმებს/)
    assert.doesNotMatch(ui.textContent!,/ბარათი მიბმულია|Create a new ad account/)
    assert.equal(ui.querySelector('input:not([type="hidden"]),iframe,script,b'),null)
    assert.equal(ui.querySelectorAll('a[href*="billing_hub"]').length,1)
    assert.equal(ui.querySelector('a[href*="test-csrf"],a[href*="proof-"]'),null)
  }
})

test("errors and incomplete inventories never turn into creation or billing instructions",()=>{
  for(const kind of ["failed","expired","cancelled","permissions","portfolioAccess","portfolioUnavailable","empty","unknown","different"] as const){
    for(const saved of [null,linked]){
      const ui=render({check:{kind},linked:saved})
      assert.equal(ui.querySelector('a[href*="billing_hub"]'),null)
      assert.doesNotMatch(ui.textContent!,/Create a new ad account|Add payment method/)
      assert.ok(ui.querySelector('button.social-primary'))
    }
  }
  for(const panel of [{linked,notice:"changed"},{linked,notice:"unavailable"},{linked,notice:"stale"},
    {linked:{...linked,active:false}},{check:{...check,partial:true},choices},{check,choices},
    {notice:"removed"},{notice:"stale",check:{kind:"portfolioEmpty"}}] as const){
    const ui=render(panel)
    assert.equal(ui.querySelector('a[href*="billing_hub"]'),null)
    assert.doesNotMatch(ui.textContent!,/Create a new ad account|Add payment method/)
  }
})
