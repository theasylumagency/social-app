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
  for(const img of doc.images)assert.match(img.getAttribute("src")!,new RegExp("^"+path+"\\?photo=[A-Za-z0-9%-]+$"))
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
