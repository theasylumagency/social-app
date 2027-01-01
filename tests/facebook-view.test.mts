import test from "node:test"
import assert from "node:assert/strict"
import { JSDOM } from "jsdom"
import { facebookHtml } from "../src/infrastructure/web/facebook-view"
import type { FBPost, FBScreen } from "../src/infrastructure/meta/facebook-types"

const page = {id:"412", name:"Bookshop & café", businessId:"563", businessName:"Test Business"}
const csrf = "secret-csrf"
const loginUrl = "https://www.facebook.com/v27.0/dialog/oauth?client_id=123&config_id=456&redirect_uri=https%3A%2F%2Fapp.unda.pro%2Fapi%2Fmeta%2Fcallback&response_type=code&state=fb_"+"a".repeat(40)
const post: FBPost = {id:"6170f1da-98cb-4c51-bd9e-34db5a29fed4",page,message:"  Text  → 🇬🇪\n\n<draft> & book 2  ",photo:true,
  status:"draft",result:null,measuredAt:null,createdAt:"2026-12-24T12:22:00Z",postId:null}
const result = {permalink:"https://www.facebook.com/412/posts/32",views:0,reach:null,reactions:45,comments:12,shares:0}
const published:FBPost = {...post,postId:"412_32",status:"published",measuredAt:"2026-12-24T13:22:00Z",result}
const visuals = [{id:"e87f6080-9d92-4711-91e6-167b65994912",label:'Book</option><input name="extra">',ratio:"4:5"},
  {id:"27a366d5-04cc-4d9d-b38e-121f2ff2469c",label:"Coffee",ratio:"1:1"}]
const cards = [{title:'Book"><img onerror="x">',link:"https://unda.pro/?a=1&b=2",image:"a".repeat(43)},
  {title:"Coffee",link:"https://www.unda.pro/#social",image:"b_-".repeat(14)+"a"}]
const planned:FBPost = {...post,photo:false,cards,scheduledAt:"2028-01-05T23:25:00.000Z"}
function render(tab:FBScreen["tab"], overrides:Partial<FBScreen> = {}) {
  const path = overrides.review ? "/api/meta/review" : "/api/meta/trial"
  const dom = new JSDOM(facebookHtml({tab, path, csrf, canPublish:true, page, review:false, posts:[], ...overrides}))
  const doc = dom.window.document
  assert.equal(doc.documentElement.lang,overrides.review?"en":"ka")
  assert.equal(doc.querySelector("meta[name=referrer]")?.getAttribute("content"),"same-origin")
  assert.equal(doc.querySelectorAll("main h1").length,1)
  assert.equal(doc.querySelectorAll("nav a[aria-current=page]").length,1)
  assert.equal(doc.querySelector("script,link,iframe,embed,object,[onerror],[onclick],[formaction],[style]"),null)
  assert.doesNotMatch(doc.querySelector("style")!.textContent,/url\(|@import/i)
  for(const img of doc.images){
    const src=img.getAttribute("src")!
    if(!overrides.review && src.startsWith("/cabinet/"))assert.match(src,/^\/cabinet\/brand\?visual=asset&id=[\w-]+$/)
    else if(!overrides.review && src.startsWith(path+"?card="))assert.match(src,/^\/api\/meta\/trial\?card=[\w-]{43}$/)
    else assert.match(src,new RegExp("^"+path+"\\?photo=[A-Za-z0-9%-]+$"))
  }
  for(const a of doc.links) {
    const href = a.getAttribute("href")!
    if(!href.startsWith("/")) {
      assert.match(a.getAttribute("rel")!,/noreferrer/)
      assert.match(href,/^https:\/\/(?:www\.facebook\.com|business\.facebook\.com|facebook\.com|unda\.pro)\//)
    }
    assert.ok(!href.includes(csrf))
  }
  for (const form of doc.forms){
    assert.equal(form.method,"post")
    if(form.getAttribute("action")==="/beta/logout"){
      assert.ok(overrides.review)
      continue
    }
    assert.equal(form.getAttribute("action"),path + (overrides.brandRoute ? "?brand=" + encodeURIComponent(overrides.brandRoute) : ""))
    assert.equal(form.querySelector<HTMLInputElement>("input[name=csrf]")?.value,csrf)
    assert.equal(form.querySelectorAll("[name=action]").length,1)
  }
  return doc
}

test("an isolated reviewer and a member get the same localized connection flow",()=>{
  const doc=render("connections",{page:null})
  assert.equal(doc.querySelector("button[value=start]")?.textContent,"Facebook-გვერდის დაკავშირება")
  assert.ok(doc.querySelector('a[href="/cabinet?tab=connections"]'))
  assert.ok(!doc.querySelector("[value=publish]"))
  const guest=render("connections",{page:null,review:true})
  assert.equal(guest.querySelector("button[value=start]")?.textContent,"Connect Facebook Page")
  assert.equal(guest.querySelector('form[action="/beta/logout"] button')?.textContent,"Sign out")
  assert.doesNotMatch(guest.body.innerHTML,/\/cabinet|The asylum|[ა-ჰ]/)
  for (const step of [guest, render("login",{review:true,loginUrl}), render("connections",{review:true})]) {
    assert.match(step.body.textContent,/Signing out clears UNDA’s access to your review data/)
    assert.match(step.body.textContent,/creation, editing and deletion. UNDA only creates posts you explicitly approve/)
  }
  assert.ok(render("connections",{review:true}).querySelector('main a[href="/api/meta/review?tab=posts"]'))
  assert.ok(!render("connections").querySelector("button[value=disconnect]"))
  assert.equal(render("disconnect").querySelector<HTMLInputElement>('input[name="pageId"]')?.value,page.id)
  assert.equal(render("disconnect",{page:null}).querySelector("button[value=disconnect]"),null)
})

test("connected Pages can renew access via a protected form, with both permission disclosures",()=>{
  for(const review of [true,false]) {
    const doc=render("connections",{review})
    const renew=doc.querySelector<HTMLButtonElement>("button.secondary[value=start]")
    assert.equal(renew?.textContent,review?"Renew access":"კავშირის განახლება")
    assert.equal(renew?.form?.querySelector<HTMLInputElement>("[name=csrf]")?.value,csrf)
    assert.ok(doc.querySelector("a[href*='tab=disconnect']"))
    assert.equal(render("connections",{review,csrf:""}).querySelector("button[value=start]"),null)
    for(const step of [doc,render("connections",{review,page:null}),render("login",{review,loginUrl})]){
      assert.match(step.body.textContent,review?/reading other people’s content and deleting comments/:/სხვა ადამიანების მასალების წაკითხვასა და კომენტარების წაშლას/)
      assert.match(step.body.textContent,review?/only reaction and comment counts/:/მხოლოდ რეაქციებისა და კომენტარების რაოდენობას/)
      assert.match(step.body.textContent,review?/never request comment text or author details, delete posts or comments, or run ads/:/ავტორების ვინაობას არ ვითხოვთ, პოსტებსა და კომენტარებს არ ვშლით და რეკლამას არ ვუშვებთ/)
    }
  }
})

test("only an unambiguous Facebook Login for Business URL is exposed",()=>{
  const doc=render("login",{loginUrl})
  assert.equal(doc.querySelector("main a.primary")?.getAttribute("href"),loginUrl)
  for(const unsafe of [loginUrl+"&access_token=secret",loginUrl+"&state=secret",loginUrl+"#secret",loginUrl.replace("www.","secret@www."),
    loginUrl.replace(".com/",".com.bad.example/"),loginUrl.replace("https://","http://"),loginUrl.replace("app.unda.pro","example.org")]){
    const bad=render("login",{loginUrl:unsafe})
    assert.equal(bad.querySelector("a[href*='facebook.com']"),null)
    assert.ok(!bad.body.innerHTML.includes("secret@"))
  }
})

test("selection requires an explicit scoped POST and escapes Page names",()=>{
  const name='</bdi><img src=x onerror="x"> & 女'
  const key='x"><input name="duplicate">'
  const doc=render("select",{pages:[page,{...page,id:"7",name,businessName:name}],key})
  const choices=Array.from(doc.querySelectorAll("section form"))
  assert.deepEqual(choices.map(f=>f.querySelector<HTMLInputElement>('input[name="pageId"]')?.value),["412","7"])
  assert.equal(doc.querySelectorAll("section bdi")[2]?.textContent,name)
  assert.equal(doc.querySelector("input[name=duplicate]"),null)
  assert.equal(doc.querySelector<HTMLInputElement>("form input[name=key]")?.value,key)
  assert.ok(doc.querySelector("button[value=cancel]"))
  assert.equal(doc.querySelector("button[value=publish]"),null)
})

test("one eligible Page asks for scoped confirmation once and keeps its proof and the cancel path",()=>{
  const choice={page:null,pages:[page],key:"one",brandRoute:"brand-42",brandName:"Bookshop <shop>",
    pageProof:(p:typeof page)=>"proof-"+p.id}
  const doc=render("select",choice)
  assert.equal(doc.querySelector("h1")?.textContent,"დავაკავშიროთ ეს გვერდი?")
  assert.equal(doc.querySelector(".tag bdi")?.textContent,choice.brandName)
  assert.deepEqual(Array.from(doc.querySelectorAll(".account bdi"),n=>n.textContent),[page.name,page.businessName])
  assert.equal(doc.querySelectorAll("button[value=select]").length,1)
  assert.equal(doc.querySelector("input[name=pageProof]")?.getAttribute("value"),"proof-412")
  assert.equal(doc.querySelector("input[name=pageId]")?.getAttribute("value"),page.id)
  assert.ok(doc.querySelector("button[value=cancel]"))
  assert.equal(doc.querySelector("[autofocus], [checked], button[value=publish]"),null)
  assert.equal(render("select",{...choice,key:""}).querySelector("[value=select]"),null)
  assert.equal(render("select",{...choice,csrf:""}).querySelector("[value=select]"),null)
  const review=render("select",{page:null,pages:[page],key:"two",review:true})
  assert.equal(review.querySelector("[value=select]")?.textContent,"Connect this Page")
  assert.doesNotMatch(review.body.textContent,/[ა-ჰ]/)
})

test("one Page and its owner stay distinct from the UNDA brand before and after linking",()=>{
  const owner = {...page,name:"Valiko AI",businessName:"Agro <Trade> & Co"}
  const identity = {brandRoute:"brand-42",brandName:"Valiko <store>"}
  const candidate = {page:null,pages:[owner],key:"once",...identity}
  const pending = render("select",candidate)
  const saved = render("connections",{...identity,page:owner})
  const studio = new JSDOM(facebookHtml({...candidate,path:"/api/meta/trial",tab:"select",csrf,
    review:false,canPublish:true,posts:[]},true)).window.document
  for(const doc of [pending,saved,studio]){
    assert.equal(doc.querySelector("main .tag bdi")?.textContent,identity.brandName)
    assert.equal(doc.querySelector(".page-identity h2")?.textContent,owner.name)
    assert.equal(doc.querySelector(".page-identity p")?.textContent,`გვერდის მფლობელია „${owner.businessName}“.`)
    assert.equal(doc.querySelector(".page-identity details [dir=auto]")?.textContent,owner.businessName)
    assert.equal(doc.querySelector(".page-identity details:not([open]) [dir=ltr]")?.textContent,owner.id)
    assert.equal(doc.querySelector("trade,store,[value=publish]"),null)
  }
  assert.match(studio.querySelector("button[value=select]")!.textContent,/კვლევაზე დაბრუნება/)
  assert.equal(studio.querySelectorAll("form").length,2)
  assert.equal(saved.querySelector("[value=select]"),null)
  assert.equal(pending.querySelector(".access"),null)
  assert.match(pending.body.textContent,/არაფერი გამოქვეყნდება/)
  assert.match(saved.body.textContent,/მხოლოდ შენი დადასტურებით/)
  assert.match(render("connections",{...identity,page:owner,canPublish:false}).body.textContent,/გამოქვეყნება ჯერ გამორთულია/)
  assert.ok(render("connections",{page:owner,error:"error"}).querySelector("details.access[open]"))
  const renewal=render("select",{...candidate,page:owner})
  assert.equal(renewal.querySelector("button[value=select]")?.textContent,"კავშირის განახლება")
  assert.equal(renewal.querySelector("h1")?.textContent,"განვაახლოთ კავშირი?")
})

test("member choices group by portfolio ID, rank only one exact brand match and preserve distinct grants",()=>{
  const second={...page,id:"55",name:"Valiko AI store",businessId:"82",businessName:"Agro & Co"}
  const matched={...second,id:"56",name:"Valiko AI"}
  const pages=[page,second,matched]
  const options={page:null,pages,key:"many",brandName:"  VALIKO AI  ",pageProof:(p:typeof page)=>p.businessId+"-"+p.id}
  const doc=render("select",options)
  assert.deepEqual(Array.from(doc.querySelectorAll("section h2 bdi"),e=>e.textContent),[second.businessName,page.businessName])
  const forms=Array.from(doc.querySelectorAll("section form"))
  assert.deepEqual(forms.map(f=>Array.from(f.querySelectorAll<HTMLInputElement>("input"),i=>i.value)),[
    [csrf,"many","56","82-56"],[csrf,"many","55","82-55"],[csrf,"many","412","563-412"],
  ])
  assert.equal(doc.querySelector("[autofocus], [checked], button[value=publish]"),null)
  assert.deepEqual(pages.map(p=>p.id),["412","55","56"])
  const duplicate=render("select",{...options,pages:[...pages,{...page,id:"77",name:matched.name}]})
  assert.equal(duplicate.querySelector("input[name=pageId]")?.getAttribute("value"),"412")
  assert.equal(duplicate.querySelectorAll("button[value=select]").length,4)
  assert.ok(duplicate.querySelector(".page-choice small")?.textContent?.includes("ID 412"))
  assert.equal(duplicate.querySelector(".page-identity"),null)
})

test("membership login preserves other grants and disconnect distinguishes local jobs from Facebook schedules",()=>{
  for(const tab of ["login","connections"] as const){
    const doc=render(tab,{page:null,loginUrl,brandRoute:"another"})
    assert.match(doc.body.textContent,/მონიშნული დატოვე/)
    assert.doesNotMatch(doc.body.textContent,/მონიშნე მხოლოდ|The asylum Agency/)
  }
  const warning=render("disconnect").body.textContent
  assert.match(warning,/Instagram-იც დააკავშირე/)
  assert.match(warning,/ხელახლა უნდა დაგეგმო/)
  assert.match(warning,/Facebook-ზე უკვე დაგეგმილი პოსტები განრიგში დარჩება/)
  assert.match(warning,/ნებართვები არ გაუქმდება/)
})

test("draft creation, edit and explicit approval stay separate; credentials and editable content never travel with approval",()=>{
  const seed="\nDraft </textarea><script>bad()</script>"
  const editor=render("posts",{seed})
  assert.equal(editor.querySelector("textarea")?.value,seed)
  assert.equal(editor.querySelector("form")?.enctype,"multipart/form-data")
  assert.equal(editor.querySelector<HTMLInputElement>("input[name=photo]")?.accept,"image/jpeg,image/png,image/webp")
  assert.ok(editor.querySelector("button[value=draft]"))
  assert.equal(editor.querySelector("button[value=publish]"),null)
  const edit=render("edit",{post})
  assert.equal(edit.querySelector("textarea")?.value,post.message)
  assert.equal(edit.querySelector<HTMLInputElement>("[name=sourceId]")?.value,post.id)
  assert.equal(edit.querySelector<HTMLInputElement>("[name=keepPhoto]")?.checked,true)
  const preview=render("preview",{post,review:true})
  assert.equal(preview.querySelector(".preview p")?.textContent,post.message)
  assert.equal(preview.querySelector(".preview img")?.getAttribute("src"),"/api/meta/review?photo="+post.id)
  assert.equal(preview.querySelector("button[value=publish]")?.textContent,"Publish publicly now")
  assert.ok(preview.querySelector('a[href*="tab=edit"]'))
  assert.equal(preview.querySelector("textarea,[name=message],[name=photo]"),null)
  assert.deepEqual(Array.from(preview.querySelectorAll<HTMLInputElement>("main form input"),n=>[n.name,n.value]),
    [["csrf",csrf],["id",post.id],["pageId",page.id]])
  for(const change of [{page:null},{page:{...page,id:"11"}},{page:{...page,businessId:"11"}},{canPublish:false},{csrf:""},{path:"https://example.org"}]){
    assert.equal(render("preview",{post,...change}).querySelector("[value=publish]"),null)
  }
})

test("owner chooses a format, sees private numbered assets and can prepare two to five cards",()=>{
  const single=render("posts",{visuals})
  assert.ok(single.querySelector('a[href="/api/meta/trial?tab=posts&format=carousel"]'))
  assert.ok(single.querySelector('input[name=photo]'))
  assert.equal(single.querySelector("input[name=format]"),null)
  assert.equal(single.querySelector<HTMLSelectElement>("select[name=asset]")?.value,"")
  assert.equal(single.querySelector<HTMLInputElement>("input[name=schedule]")?.value,"")
  assert.deepEqual(Array.from(single.images,img=>img.getAttribute("src")),visuals.map(v=>"/cabinet/brand?visual=asset&id="+v.id))
  assert.match(single.querySelector(".gallery")!.textContent,/№1.*4:5/)
  const form=render("posts",{visuals,carousel:true,when:"2028-01-06T03:25"})
  assert.ok(form.querySelector('a[href="/api/meta/trial?tab=posts"]'))
  assert.equal(form.querySelector('input[name=photo],select[name=asset],input[name=extra]'),null)
  assert.equal(form.querySelector<HTMLInputElement>("input[name=format]")?.value,"carousel")
  assert.equal(form.querySelectorAll("fieldset").length,5)
  for(let i=1;i<=5;i++){
    const title=form.querySelector<HTMLInputElement>("[name=title"+i+"]")!
    const url=form.querySelector<HTMLInputElement>("[name=link"+i+"]")!
    assert.equal(title.required,i<=2)
    assert.equal(title.maxLength,70)
    assert.equal(url.type,"url")
    assert.equal(url.required,i<=2)
    assert.equal(url.value,i<=2?"https://unda.pro/":"")
    assert.ok(form.querySelector("input[type=file][name=photo"+i+"]"))
    const select=form.querySelector<HTMLSelectElement>("select[name=asset"+i+"]")!
    assert.deepEqual(Array.from(select.options,o=>o.value),["",...visuals.map(v=>v.id)])
    assert.ok(select.options[1]!.textContent.includes(visuals[0]!.label))
  }
  const time=form.querySelector<HTMLInputElement>("input[name=schedule]")!
  assert.equal(time.type,"datetime-local")
  assert.equal(time.value,"2028-01-06T03:25")
  assert.equal(time.required,false)
  assert.match(form.body.textContent,/თბილისი .*UTC\+4/)
  assert.match(form.body.textContent,/10 წუთიდან 30 დღემდე/)
  assert.ok(form.querySelector("button[value=draft]"))
  assert.equal(form.querySelector("button[value=publish]"),null)
})

test("isolated reviewer and inactive publication mode retain basic composer only",()=>{
  for(const mode of [{review:true},{canPublish:false}]) {
    const doc=render("posts",{...mode,carousel:true,visuals,when:"2028-01-06T03:25"})
    assert.ok(doc.querySelector("input[name=photo]"))
    assert.equal(doc.querySelector("select,[name=format],[name=schedule],fieldset,.gallery,.formats"),null)
    assert.doesNotMatch(doc.body.innerHTML,/visual=asset|format=carousel|2028-01-06/)
    assert.equal(render("edit",{post:planned,...mode}).querySelector("textarea"),null)
    assert.equal(render("preview",{post:planned,...mode}).querySelector("button[value=publish]"),null)
  }
})

test("editing a scheduled carousel preserves its order, private previews and Tbilisi time",()=>{
  const doc=render("edit",{post:planned,visuals})
  assert.equal(doc.querySelector<HTMLInputElement>("[name=sourceId]")?.value,planned.id)
  assert.equal(doc.querySelector<HTMLInputElement>("[name=format]")?.value,"carousel")
  assert.equal(doc.querySelector<HTMLInputElement>("[name=schedule]")?.value,"2028-01-06T03:25")
  assert.equal(doc.querySelector(".formats,[name=keepPhoto]"),null)
  for(const [index,card] of cards.entries()) {
    const row=doc.querySelectorAll("fieldset")[index]!
    assert.equal(row.querySelector<HTMLInputElement>("[name=title"+(index+1)+"]")?.value,card.title)
    assert.equal(row.querySelector<HTMLInputElement>("[name=link"+(index+1)+"]")?.value,card.link)
    assert.equal(row.querySelector("img")?.getAttribute("src"),"/api/meta/trial?card="+card.image)
    assert.equal(row.querySelector("select")?.value,"")
    assert.equal(row.querySelector<HTMLInputElement>("input[type=file]")?.required,false)
  }
})

test("a scheduled approval includes the exact time, destination and ordered card previews, never editable fields",()=>{
  const doc=render("preview",{post:planned})
  const figures=Array.from(doc.querySelectorAll(".preview .cards figure"))
  assert.deepEqual(figures.map(f=>f.querySelector("bdi")?.textContent),cards.map(c=>c.title))
  assert.deepEqual(figures.map(f=>f.querySelector("[dir=ltr]")?.textContent),cards.map(c=>c.link))
  assert.deepEqual(figures.map(f=>f.querySelector("img")?.getAttribute("src")),cards.map(c=>"/api/meta/trial?card="+c.image))
  assert.equal(doc.querySelector("time")?.dateTime,planned.scheduledAt)
  assert.match(doc.querySelector("time")!.textContent,/03:25.*UTC\+4/)
  assert.match(doc.body.textContent,/Meta Business Suite/)
  assert.doesNotMatch(doc.body.textContent,/დადასტურებისთანავე/)
  assert.equal(doc.querySelector("button[value=publish]")?.textContent,"ვადასტურებ, დაგეგმე გამოქვეყნება")
  assert.deepEqual(Array.from(doc.querySelectorAll<HTMLInputElement>("main form input"),i=>[i.name,i.value]),
    [["csrf",csrf],["id",planned.id],["pageId",page.id]])
  assert.equal(render("preview",{post:{...post,scheduledAt:planned.scheduledAt!}}).querySelector("button[value=publish]")?.textContent,
    "ვადასტურებ, დაგეგმე გამოქვეყნება")
  for(const change of [{canPublish:false,error:"Check domain"},{error:"Check domain"},{post:{...planned,scheduledAt:"bad"}}])
    assert.equal(render("preview",{post:planned,...change}).querySelector("[value=publish]"),null)
})

test("scheduled posts remain manageable in Meta after disconnect and never expose premature results",()=>{
  const sent:FBPost={...planned,status:"scheduled",postId:"412_32",result}
  for(const active of [page,null,{...page,id:"100"}]) {
    const doc=render("results",{posts:[sent],page:active})
    assert.match(doc.body.textContent,/დაგეგმილია/)
    assert.match(doc.body.textContent,/გვერდის გათიშვა დაგეგმილ გამოქვეყნებას არ აუქმებს/)
    assert.match(doc.body.textContent,/Meta Business Suite/)
    assert.equal(doc.querySelector("dl,[value=publish],a[href*='facebook.com'],a[href*='tab=edit']"),null)
    assert.equal(!!doc.querySelector("button[value=refresh]"),active===page)
    if(active===page)assert.equal(doc.querySelector<HTMLInputElement>("input[name=id]")?.value,planned.id)
  }
  assert.match(render("disconnect").body.textContent,/Meta Business Suite/)
  assert.doesNotMatch(render("disconnect",{review:true}).body.textContent,/Meta Business Suite/)
  assert.equal(render("preview",{post:sent}).querySelector("[value=publish]"),null)
  assert.equal(render("results",{posts:[sent],review:true}).querySelector("[value=refresh],.cards"),null)
})

test("pending, unknown, rejected and already published statuses cannot be submitted again",()=>{
  for(const status of ["sending","unknown","rejected","published"] as const) {
    const current={...post,status}
    const doc=render("preview",{post:current,review:true})
    assert.equal(doc.querySelector("button[value=publish],button[value=draft],a[href*='tab=edit']"),null)
    if(status==="sending"||status==="unknown")assert.match(doc.body.textContent,/will not send this request again/)
    assert.equal(render("edit",{post:current}).querySelector("textarea"),null)
  }
})

test("results show missing data separately from zero, and refresh only the same Page",()=>{
  const doc=render("results",{posts:[published],review:true})
  assert.deepEqual(Array.from(doc.querySelectorAll("dd"),node=>node.textContent),["0","—","45","12","0"])
  assert.equal(doc.querySelector("a[target=_blank]")?.getAttribute("href"),result.permalink)
  assert.ok(doc.querySelector("[value=refresh]"))
  assert.equal(doc.querySelector<HTMLInputElement>("main input[name=id]")?.value,post.id)
  assert.match(doc.body.textContent,/Last updated/)
  assert.equal(render("results",{posts:[published],page:null}).querySelector("[value=refresh]"),null)
  for(const permalink of ["https://www.facebook.com/412/posts/33","https://www.facebook.com/999/posts/32",
    "https://www.facebook.com/412/posts/32?access_token=abc","javascript:alert(1)","https://example.org/",""]){
    const hidden=render("results",{posts:[{...published,result:{...result,permalink}}]})
    assert.equal(hidden.querySelector("a[target=_blank]"),null)
  }
  const empty=render("results",{posts:[{...published,result:null}],error:"<script>bad()</script>",notice:"<iframe>"})
  assert.equal(empty.querySelector("dl"),null)
  assert.equal(empty.querySelector("[role=alert]")?.textContent,"<script>bad()</script>")
  assert.ok(empty.querySelector("[value=refresh]"))
})

test("only unavailable engagement counts suggest renewal, once for the connected Page",()=>{
  for(const review of [true,false]) {
    const missingReactions={...published,result:{...result,reactions:null,comments:0}}
    const missingComments={...published,result:{...result,reactions:0,comments:null}}
    const hint=review?/may need to renew Page access/:/შესაძლოა კავშირის განახლება დაგჭირდეს/
    for(const posts of [[missingReactions],[missingComments],[missingComments,missingReactions]]) {
      const doc=render("results",{review,posts})
      assert.match(doc.body.textContent,hint)
      assert.equal(doc.querySelectorAll("main p.note a[href*='tab=connections']").length,1)
    }
    const zero={...published,result:{...result,reactions:0,comments:0}}
    assert.doesNotMatch(render("results",{review,posts:[zero]}).body.textContent,hint)
    assert.doesNotMatch(render("results",{review,posts:[missingReactions],page:null}).body.textContent,hint)
  }
})

test("a published post has a canonical Facebook link even before metrics arrive, only for a valid Page-scoped ID",()=>{
  for (const data of [null,{...result,permalink:null}]) {
    const linkFor = (postId:string|null) => render("results",{posts:[{...published,result:data,postId}]})
      .querySelector("a[target=_blank]")?.getAttribute("href")
    assert.equal(linkFor("412_32"),result.permalink)
    for (const id of [null,"0","412_0","412_32?token=abc","412_32/","999_32"]) assert.equal(linkFor(id),undefined)
  }
})

const story:FBPost={...post,story:true,message:""}
const storyUrl="https://www.facebook.com/stories/412/abc_123%3D/?view_single=1"
const liveStory:FBPost={...story,status:"published",publishedAt:new Date().toISOString(),postId:"412_589",
  result:{permalink:storyUrl,views:0,reach:null,reactions:null,comments:null,shares:null}}

test("owner Story composer offers a private, directly selectable gallery and photo upload, never a caption or schedule",()=>{
  const href="/api/meta/trial?tab=posts&format=story"
  const switcher=render("posts").querySelector('.formats a[href="'+href+'"]')
  assert.equal(switcher?.textContent,"ფოტო Story")
  const form=render("posts",{story:true,visuals,seed:"Not in this Story",when:"2028-01-06T03:25"})
  assert.equal(form.querySelector(".formats a[aria-current=page]")?.getAttribute("href"),href)
  assert.ok(form.querySelector('input[type=hidden][name=format][value=story]'))
  assert.equal(form.querySelector("textarea,[name=message],[name=schedule],[name=extra],[value=publish],[name=confirmStory]"),null)
  assert.doesNotMatch(form.body.textContent,/Not in this Story|2028-01-06|სურვილისამებრ/)
  assert.equal(form.querySelector(".story-choice img")?.getAttribute("alt"),visuals[0]!.label)
  const choices=Array.from(form.querySelectorAll<HTMLInputElement>(".story-choice input[type=radio][name=asset]"))
  assert.deepEqual(choices.map(c=>c.value),visuals.map(v=>v.id))
  choices[0]!.click()
  choices[1]!.click()
  assert.equal(form.querySelector<HTMLInputElement>("[name=asset]:checked")?.value,visuals[1]!.id)
  assert.equal(form.querySelector<HTMLInputElement>("[name=photo]")?.required,false)
  assert.ok(form.querySelector("button[value=draft]"))
  const upload=render("posts",{story:true})
  assert.equal(upload.querySelector<HTMLInputElement>("[name=photo]")?.required,true)
  const edit=render("edit",{post:story,visuals})
  assert.ok(edit.querySelector('input[name=format][value=story]'))
  assert.equal(edit.querySelector<HTMLInputElement>("[name=sourceId]")?.value,story.id)
  assert.equal(edit.querySelector<HTMLInputElement>("[name=keepPhoto]")?.checked,true)
  assert.equal(edit.querySelector("textarea,[name=schedule],.formats"),null)
})

test("Story preview requires explicit acknowledgement of immediate public Story only, bound to draft and Page",()=>{
  const preview=render("preview",{post:story})
  assert.equal(preview.querySelector(".story-frame img")?.getAttribute("src"),"/api/meta/trial?photo="+story.id)
  assert.match(preview.body.textContent,/24 საათით/)
  assert.match(preview.body.textContent,/ფიდში პოსტი არ დაემატება/)
  assert.match(preview.body.textContent,/რეკლამა არ ჩაირთვება/)
  assert.equal(preview.querySelector(".account bdi")?.textContent,page.name)
  assert.equal(preview.querySelector("textarea, input[type=file], [name=schedule]"),null)
  const form=preview.querySelector<HTMLButtonElement>("button[value=publish]")!.form!
  const check=form.querySelector<HTMLInputElement>("input[name=confirmStory]")!
  assert.equal(check.type,"checkbox")
  assert.equal(check.checked,false)
  assert.equal(form.checkValidity(),false)
  check.click()
  assert.ok(form.checkValidity())
  assert.deepEqual(Array.from(form.querySelectorAll<HTMLInputElement>("input"),n=>[n.name,n.value]),
    [["csrf",csrf],["id",story.id],["pageId",page.id],["confirmStory","1"]])
  for (const change of [{page:null},{page:{...page,id:"77"}},{error:"Bad file"},{canPublish:false},{csrf:""},
    {post:{...story,photo:false}},{post:{...story,message:"Feed"}},{post:{...story,cards}},
    {post:{...story,scheduledAt:planned.scheduledAt!}},{post:liveStory}]){
    assert.equal(render("preview",{post:story,...change}).querySelector("[value=publish],[name=confirmStory]"),null)
  }
})

test("Story links expire and never fall back to feed links, including mixed results lists",()=>{
  const mixed=render("results",{posts:[liveStory,published]})
  const rows=mixed.querySelectorAll("article")
  assert.equal(rows.length,2)
  assert.match(rows[0]!.textContent,/Story-ს ვადა იწურება/)
  assert.equal(rows[0]!.querySelector("a[target=_blank]")?.getAttribute("href"),storyUrl)
  assert.deepEqual(Array.from(rows[0]!.querySelectorAll("dd"),e=>e.textContent),["0","—"])
  assert.equal(rows[1]!.querySelector("a[target=_blank]")?.getAttribute("href"),result.permalink)
  assert.doesNotMatch(mixed.body.textContent,/შესაძლოა კავშირის განახლება დაგჭირდეს/)
  const expired=render("results",{posts:[{...liveStory,publishedAt:"2020-01-01T10:15:00Z"}]})
  assert.match(expired.body.textContent,/24 საათი გავიდა/)
  assert.equal(expired.querySelector("a[target=_blank]"),null)
  for(const change of [{result:null},{result},{postId:"555_777"},{publishedAt:"invalid"},
    {result:{...result,permalink:"https://www.facebook.com.evil/stories/123/abc"}}]){
    const hidden=render("results",{posts:[{...liveStory,...change}]})
    assert.equal(hidden.querySelector("a[target=_blank]"),null)
    assert.ok(hidden.querySelector("button[value=refresh]"))
  }
  const review=render("posts",{posts:[story]})
  assert.equal(review.querySelector("article img")?.getAttribute("src"),"/api/meta/trial?photo="+story.id)
  assert.equal(review.querySelector("article a")?.getAttribute("href"),"/api/meta/trial?tab=preview&id="+story.id)
})

test("Story controls are owner-only and never leak into the isolated reviewer",()=>{
  for(const tab of ["posts","edit","preview","results"] as const) {
    const reviewer=render(tab,{review:true,story:true,post:story,posts:[story,liveStory],visuals})
    assert.doesNotMatch(reviewer.body.innerHTML,/Story|story|[ა-ჰ]|visual=asset|[?]photo=/)
    assert.equal(reviewer.querySelector("[value=publish],[name=format]"),null)
  }
  const paused=render("posts",{canPublish:false,story:true,visuals})
  assert.equal(paused.querySelector("[name=format],a[href*=story]"),null)
})

test("Story numbers unavailable: show only a Page-bound report instead of empty counters",()=>{
  const noCounts={...liveStory,result:{...liveStory.result!,views:null,
    permalink:"https://facebook.com/stories/777/UzpfSVNDOjc4OQ%3D%3D/?view_single=1"}}
  const needle='a[href^="https://business.facebook.com/"]'
  const doc=render("results",{posts:[noCounts]})
  assert.equal(doc.querySelector(needle)?.getAttribute("href"),
    "https://business.facebook.com/latest/insights/object_insights/?asset_id=412&content_id=789")
  for (const permalink of [null,storyUrl,"https://evil.test/stories/777/UzpfSVNDOjc4OQ==/",
    "https://facebook.com/stories/777/UzpfSVNDOjA=/","https://facebook.com/stories/777/UzpfSVNDOjc4OQ==/extra"]) {
    const safe=render("results",{posts:[{...noCounts,result:{...noCounts.result,permalink}}]})
    assert.equal(safe.querySelector(needle)?.getAttribute("href"),"https://business.facebook.com/latest/insights/content?asset_id=412")
  }
  assert.equal(doc.querySelector("dd"),null)
  assert.match(doc.body.textContent,/Story-ის სტატუსის შემოწმება/)
  for (const postId of ["413_589","412_589?key=oops","412_0",null]) {
    assert.equal(render("results",{posts:[{...noCounts,postId}]}).querySelector(needle),null)
  }
  assert.equal(render("results",{page:null,posts:[noCounts]}).querySelector(needle),null)
  assert.equal(render("results",{review:true,posts:[noCounts]}).querySelector(needle),null)
  const expired=render("results",{posts:[{...noCounts,publishedAt:"2020-01-01T10:15:00Z"}]})
  assert.ok(expired.querySelector(needle))
  assert.equal(expired.querySelector('a[href*="/stories/"]'),null)
})
