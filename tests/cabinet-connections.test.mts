import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { JSDOM } from "jsdom"
import { brandWebsite } from "../src/lib/brand/website"
import { BrandForm } from "../src/app/cabinet/brand-form"
import { ConnectionsClient } from "../src/app/workspace/connections-client"

test("brand URLs accept bare domains, preserve paths and explicit schemes, and reject unsafe or incomplete addresses",()=>{
  for (const [source,expected] of [
    ["",""], ["  almostanother.com ","https://almostanother.com"], ["www.example.ge/one?x=2#s","https://www.example.ge/one?x=2#s"],
    ["https://almostanother.com","https://almostanother.com"], ["http://example.com:8080/about","http://example.com:8080/about"],
    ["მაგალითი.გე","https://მაგალითი.გე"]
  ] as const) assert.equal(brandWebsite(source),expected)
  for (const source of ["almostanother","https://","https:////example.com","ftp://example.com","data:text/plain,example.com",
      "example..com","javascript:alert(1)","a@almostanother.com","https://a:b@almostanother.com","a b.com","a.ge/"+"b".repeat(240)])
    assert.equal(brandWebsite(source),null,source)
})

const old={id:"past",channel:"facebook" as const,name:"Old account",connected:false,canPublish:false,canFetchAnalytics:false}
const base={brandId:"b",brandName:"თითქმის სხვა სამყარო",accounts:[old],available:true,intentId:"",outcome:"",home:"/cabinet?tab=connections"}
const page={id:"p1",name:"Almost Another Universe"}

async function setup(t:TestContext){
  const dom=new JSDOM("<!doctype html><div id='root'></div>",{url:"https://app.unda.pro/cabinet?tab=connections"})
  const {window}=dom, doc=window.document
  const posts:unknown[]=[]
  let response:unknown={brandId:"b",channel:"facebook",pages:[page]}
  const globals={window,document:doc,navigator:window.navigator,IS_REACT_ACT_ENVIRONMENT:true,self:window,
    fetch:async (_url:string,input?:RequestInit)=>{
      if(input?.method==="POST" && input.body instanceof URLSearchParams){
        posts.push({path:_url,body:Object.fromEntries(input.body),redirect:input.redirect,cache:input.cache})
        return Response.json(response)
      }
      if(input?.method==="POST"){posts.push(JSON.parse(String(input.body)));return Response.json({code:"expired"},{status:422})}
      return Response.json(response)
    }}
  const originals=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  // React detects native input support when the DOM client is first imported.
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [key,descriptor] of originals)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)
  })
  const render=async (props:Parameters<typeof ConnectionsClient>[0])=>{
    await act(async()=>root.render(createElement(AppRouterContext.Provider,{value:{refresh(){}} as never},createElement(ConnectionsClient,props))))
  }
  return {window,doc,root,render,posts,reply:(data:unknown)=>{response=data}}
}

test("website input accepts a bare domain and keeps the brand name on a local validation error",async t=>{
  const {root,doc,window}=await setup(t)
  const formProps={website:"",children:createElement("input",{name:"name",defaultValue:"Brand"}),actions:null}
  await act(async()=>root.render(createElement(BrandForm,formProps)))
  const field=doc.querySelector<HTMLInputElement>("[name=website]")!
  assert.equal(field.type,"text")
  const submit=()=>doc.querySelector("form")!.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}))
  field.value="bad URL"
  await act(async()=>{assert.equal(submit(),false)})
  assert.match(doc.querySelector('[role=alert]')!.textContent,/ვებსაიტის/)
  assert.equal(doc.querySelector<HTMLInputElement>("[name=name]")!.value,"Brand")
  field.value="almostanother.com"
  await act(async()=>{assert.equal(submit(),true)})
  assert.equal(field.value,"https://almostanother.com")
})

test("starting and connected states never mix history, authorisation and disconnection actions",async t=>{
  const {doc,render,posts}=await setup(t)
  const directFacebook={name:"",href:"/api/meta/trial?brand=b",csrf:"member-start"}
  await render({...base,directFacebook})
  assert.match(doc.body.textContent,/Facebook-ზე აირჩიე გვერდი და მისი ბიზნესპორტფელი/)
  assert.match(doc.body.textContent,/Edit settings/)
  assert.equal(doc.querySelector('a[href="/api/meta/trial?brand=b"]'),null)
  assert.equal(doc.querySelector(".social-start button")?.textContent,"Facebook-ის დაკავშირება ↗")
  assert.equal(doc.querySelector(".social-danger, .social-active, dialog"),null)
  assert.doesNotMatch(doc.querySelector(".social-grid")!.textContent,/Zernio/)
  const provider=doc.querySelector<HTMLDetailsElement>(".social-foot .social-provider")!
  assert.equal(provider.open,false)
  assert.match(provider.querySelector("p")!.textContent,/LinkedIn-ს Zernio-ს დახმარებით ვუკავშირდებით/)
  assert.match(provider.querySelector("p")!.textContent,/Facebook-სა და Instagram-ს პირდაპირ Meta-ს მეშვეობით/)
  assert.equal(doc.querySelector(".social-foot a")?.getAttribute("href"),"/privacy")
  assert.match(doc.body.textContent,/დაკავშირებისას არაფერი გამოქვეყნდება/)
  assert.match(provider.textContent,/გადაამოწმე არჩეული ანგარიში და ნებართვები/)
  assert.doesNotMatch(doc.body.textContent,/Old account|კავშირი გაუქმებულია|0 დაკავშირებული/)
  await render({...base,directFacebook,accounts:[old,{...old,id:"new",connected:true,name:page.name}],outcome:"connected"})
  assert.doesNotMatch(doc.body.textContent,/Old account|Facebook-ზე გადასვლა|Facebook-ის დაკავშირება/)
  assert.equal(doc.querySelector('a[href="/api/meta/trial?brand=b"]'),null)
  assert.equal(doc.querySelector(".social-active h2")?.textContent,page.name)
  assert.equal(doc.querySelector(".social-success")?.textContent,"დაკავშირებულია")
  assert.equal(doc.querySelector("details")?.open,false)
  assert.ok(doc.querySelector("details .social-danger"))
  assert.equal(doc.querySelector("dialog")?.open,false)
  assert.equal(posts.length,0)
})

test("one click starts a scoped Facebook login without LinkedIn or IG, failed navigation is retryable",async t=>{
  const {doc,render,posts,reply}=await setup(t)
  const href="/api/meta/trial?brand=b",csrf="only-for-this-user"
  await render({...base,available:false,directFacebook:{name:"",href}})
  assert.equal(doc.querySelector(".social-start button"),null)
  await render({...base,available:false,directFacebook:{name:"",href,csrf}})
  assert.equal(posts.length,0)
  const start=doc.querySelector<HTMLButtonElement>(".social-start button")!
  assert.equal(start.disabled,false)
  reply({url:"https://example.org/v27.0/dialog/oauth"})
  await act(async()=>{start.click();start.click()})
  assert.deepEqual(posts,[{path:href,body:{action:"connections",csrf},redirect:"error",cache:"no-store"}])
  assert.match(doc.querySelector('[role="alert"]')!.textContent,/Facebook-ის ავტორიზაცია ვერ გაიხსნა/)
  assert.equal(start.disabled,false)
  await act(async()=>start.click())
  assert.equal(posts.length,2)
  await render({...base,directFacebook:{name:"Linked",href,csrf}})
  const fb=doc.querySelector(".social-start")!
  assert.equal(fb.querySelector("a")?.getAttribute("href"),href)
  assert.equal(fb.querySelectorAll("button").length,0)
})

test("one Facebook page is named and requires confirmation with no redundant radio or background actions",async t=>{
  const {doc,render,posts}=await setup(t)
  await render({...base,intentId:"one"})
  assert.ok(doc.body.textContent.includes(page.name))
  assert.doesNotMatch(doc.body.textContent,/Instagram|Old account|Facebook-ზე გადასვლა/)
  assert.equal(doc.querySelectorAll("input,details button").length,0)
  assert.equal(posts.length,0)
  const button=doc.querySelector("button")!
  assert.equal(button.disabled,false)
  await act(async()=>button.click())
  assert.deepEqual(posts,[{intentId:"one",pageId:page.id}])
  assert.match(doc.querySelector("[role=alert]")!.textContent,/დრო ამოიწურა/)
})

test("multiple Facebook pages require explicit selection and only the chosen page is submitted",async t=>{
  const {doc,render,posts,reply}=await setup(t)
  reply({brandId:"b",channel:"facebook",pages:[page,{id:"p2",name:"Studio"}]})
  await render({...base,intentId:"multiple"})
  const radios=doc.querySelectorAll<HTMLInputElement>('input[type="radio"]')
  assert.equal(radios.length,2)
  const button=doc.querySelector("button")!
  assert.equal(button.disabled,true)
  await act(async()=>radios[1]!.click())
  assert.equal(button.disabled,false)
  await act(async()=>button.click())
  assert.deepEqual(posts,[{intentId:"multiple",pageId:"p2"}])
})

test("empty or cross-brand page lists never enable a confirmation or disclose page names",async t=>{
  const {doc,render,posts,reply}=await setup(t)
  reply({brandId:"b",channel:"facebook",pages:[]})
  await render({...base,intentId:"none"})
  assert.match(doc.body.textContent,/გვერდები არ მიგვიღია/)
  reply({brandId:"another",pages:[page]})
  await render({...base,intentId:"other"})
  assert.match(doc.body.textContent,/სხვა ბრენდი/)
  assert.ok(!doc.body.textContent.includes(page.name))
  assert.equal(doc.querySelectorAll("button").length,0)
  assert.equal(posts.length,0)
})

test("LinkedIn distinguishes an organization from a member and never chooses on the user's behalf",async t=>{
  const {doc,render,posts,reply}=await setup(t)
  await render(base)
  const start=doc.querySelector<HTMLButtonElement>(".social-grid button.social-primary")!
  assert.equal(start.textContent,"LinkedIn-ის დაკავშირება ↗")
  assert.equal(start.disabled,false)
  assert.equal(doc.querySelectorAll(".social-grid button.social-primary").length,1)
  reply({brandId:"b",channel:"linkedin",pages:[
    {id:"member",name:"Alex",kind:"member"},{id:"company",name:"UNDA",kind:"organization"}]})
  await render({...base,intentId:"li"})
  assert.match(doc.body.textContent,/კომპანიის გვერდი/)
  assert.match(doc.body.textContent,/პირადი პროფილი/)
  assert.doesNotMatch(doc.body.textContent,/Facebook|Instagram/)
  const confirm=doc.querySelector("button")!
  assert.equal(confirm.disabled,true)
  assert.deepEqual(posts,[])
  await act(async()=>doc.querySelector<HTMLInputElement>('[value="company"]')!.click())
  await act(async()=>confirm.click())
  assert.deepEqual(posts,[{intentId:"li",pageId:"company"}])
})

test("a direct IG pilot shows one account and never offers duplicate Zernio authorization",async t=>{
  const {doc,render,posts}=await setup(t)
  const directInstagram={username:"sample",connected:false,href:"/api/meta/trial?panel=channels&brand=b#instagram"}
  const directFacebook={name:page.name,href:"/api/meta/trial?brand=b"}
  await render({...base,directInstagram})
  const action=()=>doc.querySelector<HTMLAnchorElement>('a[href$="#instagram"]')
  assert.equal(action(),null)
  assert.match(doc.body.textContent,/ჯერ დააკავშირე Facebook გვერდი/)
  await render({...base,directFacebook,directInstagram})
  assert.equal(action()?.getAttribute("href"),directInstagram.href)
  assert.equal(action()!.textContent,"Instagram-ის დაკავშირება →")
  assert.match(doc.body.textContent,/Instagram-ის ნებართვას ცალკე დაადასტურებ/)
  assert.doesNotMatch(doc.body.textContent,/Instagram-ზე გადასვლა/)
  await render({...base,directFacebook,directInstagram:{...directInstagram,connected:true}})
  const account=action()!.closest("section")!
  assert.equal(account.querySelector("strong")?.textContent,"@sample")
  assert.equal(account.querySelector(".social-success")?.textContent,"დაკავშირებულია")
  assert.equal(action()!.textContent,"Instagram-ის კავშირის მართვა →")
  assert.equal(account.querySelectorAll("a,button").length,1)
  assert.doesNotMatch(doc.body.textContent,/Instagram-ზე გადასვლა|Instagram-ის დაკავშირება/)
  await render({...base,directFacebook})
  assert.equal(action(),null)
  assert.match(doc.body.textContent,/Instagram-ის პირდაპირი კავშირი ამ ბრენდისთვის ჯერ მიუწვდომელია/)
  assert.doesNotMatch(doc.body.textContent,/Instagram-ზე გადასვლა|Instagram-ის დაკავშირება|@sample/)
  assert.equal(posts.length,0)
})
