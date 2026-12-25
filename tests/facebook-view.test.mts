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
      assert.match(href,/^https:\/\/(?:www\.facebook\.com|unda\.pro)\//)
    }
    assert.ok(!href.includes(csrf))
  }
  for (const form of doc.forms){
    assert.equal(form.method,"post")
    if(form.getAttribute("action")==="/beta/logout"){
      assert.ok(overrides.review)
      continue
    }
    assert.equal(form.getAttribute("action"),path)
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
