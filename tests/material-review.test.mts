import assert from "node:assert/strict"
import test from "node:test"
import sharp from "sharp"
import type { Pool } from "pg"
import { consentVersion, draftAmendment, textLimit } from "../src/lib/brand/material-review"
import { materialReasoner, reviewMaterial } from "../src/infrastructure/web/review-material"

process.env.OPENAI_API_KEY="offline-mock"
process.env.BILLING_MODE="flitt-sandbox"
process.env.SOCIAL_STUDIO_ENABLED="true"

const pool={query:async(sql:string,[owner,brand]:string[])=>{
  assert.match(sql.replace(/\s+/g," "),/^SELECT .*billing_access/)
  assert.match(sql,/owner_user_id=\$1 AND b.id=\$2/)
  return {rows:owner!=="stranger"&&brand==="brand"?[{name:"PRIVATE",notes:"NOT-SHARED"}]:[]}
}} as unknown as Pool
const example={source:"Green tea",observation:"model opinion",hypothesis:"guess",question:"how?"}
const raw="First line\r\nGreen tea for customers"
const request=(body:BodyInit=raw,mime="text/plain",consent=consentVersion,rights="yes")=>
  new Request("https://app.test/cabinet/brand?materials=review&brand=brand",{method:"POST",body,
    headers:{"content-type":mime,"x-unda-consent":consent,"x-unda-rights":rights}})
function model(source="Green tea",status=200){
  const calls:string[]=[]
  const reason=materialReasoner({fetch:async(_url,init)=>{
    calls.push(String(init?.body))
    return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({findings:[{...example,source}]})}]}]},{status})
  }})
  return {reason,calls}
}
test("permissions and active brand ownership precede body access, even with a model configured",async()=>{
  const {reason,calls}=model()
  for(const [req,owner] of [[request(raw,"text/plain",""),"owner"],[request(raw,"text/plain",consentVersion,"no"),"owner"],[request(),"stranger"]] as const){
    assert.equal((await reviewMaterial(req,pool,owner,"brand",reason)).status,403)
    assert.equal(req.bodyUsed,false)
  }
  assert.equal((await reviewMaterial(request(),pool,"owner","another",reason)).status,403)
  assert.equal(calls.length,0)
})
test("document preview has deterministic source and verified line, no sharing brand metadata",async()=>{
  const {reason,calls}=model()
  const result=await reviewMaterial(request(raw,"text/markdown"),pool,"doc","brand",reason)
  assert.equal(result.status,200)
  assert.match(result.headers.get("cache-control")!,/no-store/)
  const data=await result.json()
  assert.match(data.id,/^[a-f0-9]{16}$/)
  assert.equal(data.findings[0].source,"სტრიქონი 2 · „Green tea“")
  assert.equal(calls.length,1)
  assert.doesNotMatch(calls[0]!,/PRIVATE|NOT-SHARED|prompt_cache_key|web_search/)
  assert.equal(JSON.parse(calls[0]!).store,false)
  const draft=draftAmendment("Existing","doc.md",data.id,data.findings[0],"My own statement")!
  assert.match(draft.replace(/\s+/g," "),/Existing.*My own statement.*doc.md.*Green tea/)
  assert.doesNotMatch(draft,/model opinion|guess|how\?/)
  assert.equal(draftAmendment("","doc.md",data.id,example,""),null)
  assert.equal(draftAmendment("a".repeat(16000),"doc.md",data.id,example,"Too long"),null)
})
test("fabricated and ambiguous citations and provider failures fail closed without retry",async()=>{
  for(const [body,source,status] of [[raw,"invented",200],["tea tea","tea",200],[raw,"Green tea",503]] as const){
    const {reason,calls}=model(source,status)
    const result=await reviewMaterial(request(body),pool,"bad-cite","brand",reason)
    assert.equal(result.status,502)
    assert.equal(await result.text(),"")
    assert.equal(calls.length,1)
  }
})
test("invalid file types, malformed bytes and oversized input never leave app",async()=>{
  const {reason,calls}=model()
  for(const [req,status] of [
    [request(raw,"application/pdf"),415],[request("a".repeat(textLimit+1)),413],
    [request("a".repeat(9001)),422],[request("bad\0data"),422],
    [request(new Uint8Array([255,216,255]),"image/jpeg"),422],
    [request(new Uint8Array([0xc3,0x28])),422]
  ] as const)assert.equal((await reviewMaterial(req,pool,"reject","brand",reason)).status,status)
  assert.equal(calls.length,0)
})
test("inline photo review removes metadata, uses no remote file URL, preserves region as unconfirmed",async()=>{
  const jpeg=await sharp({create:{width:160,height:150,channels:3,background:"red"}})
    .withExif({IFD0:{Artist:"PII"}}).jpeg().toBuffer()
  const {reason,calls}=model("ზედა მარჯვენა კუთხე")
  const result=await reviewMaterial(request(new Uint8Array(jpeg),"image/jpeg"),pool,"img","brand",reason)
  assert.equal(result.status,200)
  assert.match((await result.json()).findings[0].source,/ფოტო · ზედა მარჯვენა კუთხე/)
  const body=JSON.parse(calls[0]!)
  const url=body.input[0].content[1].image_url
  assert.match(url,/^data:image\/jpeg;base64,/)
  assert.equal((await sharp(Buffer.from(url.split(",")[1],"base64")).metadata()).exif,undefined)
  assert.equal(body.store,false)
  assert.equal(calls.length,1)
})
test("the seventh request from one owner is rate limited before the model",async()=>{
  const {reason,calls}=model()
  for(let i=1;i<=7;i++)assert.equal((await reviewMaterial(request(),pool,"limited","brand",reason)).status,i===7?429:200)
  assert.equal(calls.length,6)
})

test("local selection is inert, fresh consent is required and the preview can be discarded",async t=>{
  const {JSDOM}=await import("jsdom")
  const {act,createElement}=await import("react")
  const {MaterialReview}=await import("../src/app/cabinet/material-review")
  const {window}=new JSDOM('<div id="root"></div>',{url:"https://app.test"})
  const document=window.document
  let calls=0
  const globals={window,document,IS_REACT_ACT_ENVIRONMENT:true,fetch:async(url:string,options:RequestInit)=>{
    calls++
    assert.match(url,/materials=review&brand=brand/)
    assert.equal(new Headers(options.headers).get("x-unda-consent"),consentVersion)
    assert.equal(await (options.body as Blob).text(),"First line\nGreen tea for customers")
    return Response.json({id:"0".repeat(16),findings:[example]})
  }}
  const saved=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,v] of Object.entries(globals))Object.defineProperty(globalThis,k,{configurable:true,value:v})
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(document.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [k,v] of saved)if(v)Object.defineProperty(globalThis,k,v);else Reflect.deleteProperty(globalThis,k)
  })
  let draft="Original"
  await act(async()=>root.render(createElement(MaterialReview,{brand:"brand",draft,edit:s=>{draft=s},disabled:false})))
  const input=document.querySelector<HTMLInputElement>("input[type=file]")!
  Object.defineProperty(input,"files",{value:[new File([raw],"notes.md")]})
  const choose=()=>act(async()=>{input.dispatchEvent(new window.Event("change",{bubbles:true}))})
  const press=(target:HTMLElement)=>act(async()=>target.click())
  await choose()
  assert.equal(calls,0)
  assert.equal(document.querySelector("button")?.disabled,true)
  for(const element of document.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))await press(element)
  await press(document.querySelector("button")!)
  assert.equal(calls,1)
  assert.match(document.body.textContent,/model opinion/)
  assert.equal(document.querySelector("button")?.disabled,true)
  await press([...document.querySelectorAll("button")].find(b=>b.textContent.includes("დახურვა"))!)
  assert.equal(draft,"Original")
  assert.doesNotMatch(document.body.textContent,/model opinion/)
  await choose()
  assert.equal(document.querySelectorAll("input:checked").length,0)
  assert.equal(document.querySelector("button")?.disabled,true)
  assert.equal(calls,1)
})
