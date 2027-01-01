import assert from "node:assert/strict"
import test from "node:test"
import {JSDOM} from "jsdom"
import {act,createElement,type ComponentProps} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {AdAccountCheck,audienceLoginUrl,managementLoginUrl} from "../src/app/workspace/connections-client"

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

const management={proof:"m".repeat(43),outcome:null}
const pilot:Panel={...grant,linked,management,check:null}
const managementButton='button[aria-describedby~="ads-management-scope"]'

test("the management pilot is opt-in and clearly distinguishes Meta authority from this check",()=>{
  const ui=render(pilot)
  const details=ui.querySelector("details.social-manage:not([open])")!
  const button=details.querySelector(managementButton)!
  assert.equal(button.getAttribute("type"),"button")
  assert.equal(button.textContent,"მართვის უფლების შემოწმება ↗")
  assert.match(details.textContent!,/მხოლოდ „Demo <b>shop<\/b>“ · …1111/)
  assert.match(details.textContent!,/60-დღიანი გასაღები/)
  assert.match(details.textContent!,/რეკლამის შექმნისა და შეცვლის/)
  assert.match(details.textContent!,/გასაღებს არ შეინახავს, რეკლამას არ გაუშვებს და თანხას არ დახარჯავს/)
  assert.match(details.textContent!,/ნებართვებს არ აუქმებს/)
  assert.doesNotMatch(details.textContent!,/უფლებას არ აძლევს/)
  assert.equal(details.querySelector("b"),null)
  assert.equal(ui.querySelectorAll("form").length,1)
  assertForm(ui.querySelector("form")!,"ads_unlink",linked.unlink)
  assert.ok(ui.querySelector('dialog')!.textContent!.includes("მინიჭებული ნებართვები უცვლელი დარჩება"))
  assert.equal(ui.querySelector('input[value="'+management.proof+'"]'),null)
  assert.ok(render(pilot,true).querySelector(managementButton+":disabled"))
})

test("stale, inactive, unlinked or non-pilot accounts cannot start a management login",async()=>{
  for(const change of [{linked:null},{linked:{...linked,active:false}},{management:null},{management:{...management,proof:""}},
    {notice:"changed"},{notice:"removed"},{notice:"unavailable"},{notice:"stale"},{check},{check:{kind:"expired"}},
    {check:{kind:"permissions"}},{check:{kind:"cancelled"}},{management:{...management,outcome:"account"}}] as const){
    const panel={...pilot,...change}
    assert.equal(render(panel).querySelector(managementButton),null)
    let contacted=false
    await assert.rejects(managementLoginUrl(panel,async()=>{contacted=true;throw Error()}))
    assert.equal(contacted,false)
  }
})

test("the transient management result appears outside collapsed controls for this connection only",()=>{
  for(const [key,match] of [
    ["verified",/მართვის უფლება დადასტურდა/],["permission",/ნებართვა ვერ დაგვიდასტურა/],
    ["inspection",/ვერ დავადგინეთ, რა უფლებებს მოიცავდა/],["invalid",/ავტორიზაციის ვადა ამოიწურა ან ის აღარ მოქმედებს/],
    ["scope",/რეკლამის მართვის ნებართვა არ შედიოდა/],["asset",/სხვა სარეკლამო ანგარიში ან რამდენიმე ანგარიშია არჩეული/],
    ["accountAccess",/ნებართვა დაადასტურა.*მონაცემებზე წვდომა არ მოგვცა/],
    ["accountObject",/სტატუსის წაკითხვა.*Meta 100/],
    ["accountFeature",/სტატუსის წაკითხვის უფლება.*Meta 10/],
    ["owner",/შექმნის შესაძლებლობა დაადასტურა.*მფლობელი ვერ გადავამოწმეთ.*არასრულია/],
    ["tasks",/ნებართვა დაადასტურა.*მოქმედებების სია ვერ მივიღეთ/],
    ["account",/სტატუსი ან მფლობელი/],["task",/შექმნის უფლება ვერ დავადასტურეთ/],
    ["inconclusive",/ვერ დასრულდა/],["cancelled",/გაუქმდა/]
  ] as const){
    const panel={...pilot,management:{...management,outcome:key}}
    const ui=render(panel)
    const message=ui.querySelector('section > [role="status"]')!
    assert.match(message.textContent!,match)
    assert.doesNotMatch(message.textContent!,/ads_management|access_token|debug_token|user_tasks|https?:|[0-9]{6,}/)
    if(key==="inspection")assert.doesNotMatch(message.textContent!,/უარი|არ მოგვცა|არ შედიოდა|დაადასტურა/)
    if(key!=="verified")assert.doesNotMatch(ui.textContent!,/მართვის უფლება დადასტურდა/)
    if(key==="account")assert.equal(ui.querySelector("a[href*=billing_hub],.social-success"),null)
    assert.doesNotMatch(render({...panel,linked:null}).textContent!,match)
    assert.doesNotMatch(render({...panel,notice:"changed"}).textContent!,match)
  }
})

const audienceButton='button[aria-describedby~="ads-audience-scope"]'
const research:NonNullable<Panel["research"]>={
  proof:"proof-research",createdAt:"2027-01-01T07:00:00.000Z",question:"რომელი აუდიტორია შევამოწმოთ?",
  plan:{country:"GE",groups:[{mode:"broad",terms:[]},{mode:"any",terms:["Tractor","Farming"]},
    {mode:"all",terms:["Tractor","Farming"]}]}
}
const audience:Panel={...grant,linked,check:null,research}

test("only the explicit buttons request the corresponding login, opening or rechecking is passive",async t=>{
  const dom=new JSDOM("<!doctype html><div id='root'></div>",{url:"https://app.unda.pro/cabinet"})
  const globals={window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true}
  const originals=Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const container=dom.window.document.getElementById("root")!
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(container)
  t.after(async()=>{
    await act(async()=>root.unmount())
    dom.window.close()
    for(const [key,d] of originals){if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key)}
  })
  const modes:string[]=[]
  await act(async()=>root.render(createElement(AdAccountCheck,{
    panel:{...pilot,research},page:"Demo",disabled:false,busy:false,start:mode=>modes.push(mode??"read")
  })))
  const click=async(selector:string)=>act(async()=>container.querySelector<HTMLElement>(selector)!.click())
  await click("summary")
  assert.deepEqual(modes,[])
  await click("section > .social-actions button")
  await click(managementButton)
  await click(audienceButton)
  assert.deepEqual(modes,["read","management","audience"])
})

test("read-only research shows the plan, identity and permission scope independently of management",()=>{
  const ui=render(audience)
  assert.equal(ui.querySelector(managementButton),null)
  const area=ui.querySelector("#ads-audience")!
  for(const expected of [research.question,"საქართველო (GE)","18+","Advantage+","განთავსების ადგილი მითითებული არ არის",
    "ინტერესების ფილტრის გარეშე","Tractor ან Farming","Tractor და Farming","ყველა ანგარიშის","მხოლოდ „Demo <b>shop</b>“ · …1111",
    "გასაღებს არ შეინახავს","აუდიტორიას ან რეკლამას არ შექმნის","თანხას არ დახარჯავს"]){
    assert.ok(area.textContent!.includes(expected),expected)
  }
  assert.equal(area.querySelector("form,input,b,script"),null)
  assert.equal(area.querySelector("time")!.dateTime,research.createdAt)
  assert.ok(area.querySelector(audienceButton+":enabled"))
  assert.ok(render(audience,true).querySelector(audienceButton+":disabled"))
  assert.equal(render({linked}).querySelector("#ads-audience"),null)
})

test("research never reports an unavailable audience as zero or an estimate as actual reach",()=>{
  const evidence:NonNullable<typeof research.evidence>={
    country:"GE",checkedAt:"2027-01-01T08:00:00.000Z",source:"Meta",placement:"unspecified",ageMin:18,
    advantageAudienceRequested:false,metric:"monthly_active_people",
    searches:[{term:"Tractor",status:"matched",interests:["Tractor (vehicles)"]},
      {term:"Farming",status:"ambiguous",interests:["Farming (game)","Farming (business)"]}],
    estimates:[{mode:"broad",terms:[],status:"ready",lower:1001,upper:2022},
      {mode:"any",terms:["Tractor","Farming"],status:"unresolved"},
      {mode:"all",terms:["Tractor","Farming"],status:"unavailable"}]
  }
  const area=render({...audience,research:{...research,evidence,outcome:"checked"}}).querySelector("#ads-audience")!
  assert.equal(area.querySelector("time")!.dateTime,evidence.checkedAt)
  assert.match(area.textContent!,/თვეში აქტიური ადამიანების სავარაუდო რაოდენობას/)
  assert.match(area.textContent!,/რეალური წვდომა შეიძლება განსხვავდებოდეს/)
  assert.match(area.textContent!,/რამდენიმე შესაძლო დამთხვევაა.*Farming \(game\), Farming \(business\)/)
  assert.deepEqual([...area.querySelectorAll("li strong")].map(e=>e.textContent),
    ["1,001–2,022","ინტერესი ვერ დავაზუსტეთ","შეფასება მიუწვდომელია"])
  assert.match(area.textContent!,/განაახლე გვერდი/)
  const review={recommendation:"ვცადოთ მცირე ტესტი",measure:"მოთხოვნების ხარისხი",reconsiderIf:"ინტერესი შემცირდა"}
  const reviewed=render({...audience,research:{...research,evidence,review,outcome:"cancelled"}}).querySelector("#ads-audience")!
  assert.match(reviewed.textContent!,/შემოწმება გაუქმდა.*წინა შემოწმება/)
  assert.doesNotMatch(reviewed.textContent!,/განაახლე გვერდი/)
  for(const value of Object.values(review))assert.ok(reviewed.textContent!.includes(value))
})

test("research requests only its own proof and rejects stale panels and URL substitutions",async()=>{
  for(const change of [{linked:null},{linked:{...linked,active:false}},{research:null},{research:{...research,proof:""}},
    {notice:"changed"},{notice:"stale"},{notice:"unavailable"},{check:{kind:"permissions"}},{check}] as const){
    const panel={...audience,...change}
    assert.equal(render(panel).querySelector(audienceButton),null)
    let contacted=false
    await assert.rejects(audienceLoginUrl(panel,async()=>{contacted=true;throw Error()}))
    assert.equal(contacted,false)
  }
  const login=new URL("https://www.facebook.com/v27.0/dialog/oauth")
  login.search=new URLSearchParams({client_id:"1717116366864383",config_id:"2395645327876678",
    state:"ar_"+"z".repeat(40),redirect_uri:"https://app.unda.pro/api/meta/callback",response_type:"code"}).toString()
  const url=await audienceLoginUrl({...pilot,research},async(path,init)=>{
    assert.equal(path,grant.href)
    assert.equal(init?.method,"POST")
    assert.equal(init?.cache,"no-store")
    assert.equal(init?.redirect,"error")
    assert.deepEqual([...(init?.body as URLSearchParams)],[["action","ads_audience"],["csrf",grant.csrf],["proof",research.proof]])
    return Response.json({url:login.href})
  })
  assert.equal(url,login.href)
  for(const invalid of [url.replace("facebook.com","facebook.com.invalid"),url.replace("ar_","ad_"),url.replace("ar_","am_"),
    url.replace("2395645327876678","1214602187772102"),url.replace("1717116366864383","99"),
    url.replace("app.unda.pro","other.invalid"),url.replace("response_type=code","response_type=token"),
    url+"&scope=ads_management",url+"&state=ar_other",url+"#fragment"]){
    await assert.rejects(audienceLoginUrl(audience,async()=>Response.json({url:invalid})))
  }
  await assert.rejects(audienceLoginUrl(audience,async()=>Response.json({url},{status:403})))
})

test("management POST is scoped and refuses cross-flow URLs, extra scopes, redirects and callback swaps",async()=>{
  const login=new URL("https://www.facebook.com/v27.0/dialog/oauth")
  login.search=new URLSearchParams({client_id:"1717116366864383",config_id:"1214602187772102",
    state:"am_"+"z".repeat(40),redirect_uri:"https://app.unda.pro/api/meta/callback",response_type:"code"}).toString()
  const url=await managementLoginUrl(pilot,async(path,init)=>{
    assert.equal(path,grant.href)
    assert.equal(init?.method,"POST")
    assert.equal(init?.cache,"no-store")
    assert.equal(init?.redirect,"error")
    assert.deepEqual([...(init?.body as URLSearchParams)],[["action","ads_management"],["csrf",grant.csrf],["proof",management.proof]])
    return Response.json({url:login.href})
  })
  assert.equal(url,login.href)
  for(const invalid of [url.replace("www.facebook.com","www.facebook.com.invalid"),url.replace("am_","ad_"),
    url.replace("1214602187772102","2395645327876678"),url.replace("1717116366864383","99"),
    url.replace("app.unda.pro","other.invalid"),url.replace("response_type=code","response_type=token"),
    url+"&scope=ads_management",url+"&state=am_other",url+"#fragment"]){
    await assert.rejects(managementLoginUrl(pilot,async()=>Response.json({url:invalid})))
  }
  await assert.rejects(managementLoginUrl(pilot,async()=>Response.json({url},{status:403})))
})
