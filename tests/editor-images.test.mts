import assert from "node:assert/strict"
import test from "node:test"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import { editorImages } from "../src/application/weekly-planning/editor-images"
import { scheduleFixture } from "./weekly-posts-fixture"

const site = "https://brand.example"
function fixture(){
  const run = {payload:{basis:{payload:{input:{website:site},sources:[]}}}} as unknown as PlanningRun
  const post = scheduleFixture().posts[0]!
  post.title = "როგორ შევარჩიო მოტობლოკი?"
  post.visual.description = "საერთო ხედი და მოდელის ფირფიტა"
  return {run,post}
}
function website(pages:Record<string,string|Response>, addresses=["192.45.67.10"]){
  const calls:string[]=[]
  const fetchPage:typeof fetch=async (input, init)=>{
    const url=new URL(String(input))
    calls.push(url.href)
    assert.equal(init?.redirect,"manual")
    assert.equal(init?.credentials,"omit")
    assert.ok(init?.signal)
    const page=pages[url.pathname+url.search]
    return typeof page==="string"?new Response(page,{headers:{"Content-Type":"text/html"}}):page ?? new Response("",{status:404})
  }
  return {calls,fetchPage,resolveAddresses:async()=>addresses}
}

test("title matching on the homepage and catalog, same-origin Next image originals and gallery labels",async()=>{
  const {run,post}=fixture()
  const store=website({
    "/":'<img alt="მოტობლოკი" src="/images/first.png"><a href="/catalog/equipment"><h3>ტექნიკა</h3><p>მოტობლოკები</p></a>',
    "/catalog/equipment":'<article><a href="/p/item"><img src="/_next/image?url=%2Fmedia%2Fone.webp&amp;w=640&amp;q=75" alt="მოტობლოკი AG-1"></a></article>',
    "/p/item":'<button aria-label="ფოტო 2: მოტობლოკი AG-1"><img alt="" src="/media/two.jpg"></button><img src="/media/one.webp" alt="მოტობლოკი AG-1"><img alt="ჩანთა" src="/media/bag.png">',
  })
  const found=await editorImages(run,site,[post],store)
  assert.deepEqual(found.map(i=>i.url).sort(),["/images/first.png","/media/one.webp","/media/two.jpg"].map(path=>site+path))
  assert.equal(found[0]?.page,site+"/p/item")
  assert.equal(found[0]?.label,"მოტობლოკი AG-1")
  assert.deepEqual(store.calls,[site+"/",site+"/catalog/equipment",site+"/p/item"])
})

test("matching study and catalog references are bounded and no foreign links, secrets or actions are followed",async()=>{
  const {run,post}=fixture()
  const dossier=run.payload.basis.payload
  dossier.sources=[site+"/p/first","https://other.example/p/x",site+"/checkout",site+"/p/secret?token=test"]
    .map((url,i)=>({url,key:"s"+i,title:"მოტობლოკის ფოტოები",text:"",capturedAt:""}))
  dossier.assortment={scope:"observed",pagesWithListings:3,rows:[{kind:"product",name:"მოტობლოკი",sources:["/p/second","/p/third","/p/fourth"]}]}
  const store=website({
    "/":'<a href="https://other.example/p/other">მოტობლოკი</a><a href="/p/buy?action=pay">მოტობლოკი</a>',
    "/p/first":'<h1>მოტობლოკი</h1><meta property="og:image" content="/media/main.jpeg">',
    "/p/second":Array.from({length:10},(_,i)=>'<img src="/media/'+i+'.webp" alt="მოტობლოკი">').join(""),
    "/p/third":new Response(null,{status:302,headers:{location:"https://other.example/p/redirect"}})
  })
  const found=await editorImages(run,site,[post],store)
  assert.equal(found.length,6)
  assert.ok(found.some(i=>i.url===site+"/media/main.jpeg"))
  assert.deepEqual(store.calls.sort(),["/","/p/first","/p/second","/p/third"].map(url=>site+url))
})

test("untrusted markup, private addresses, oversized responses and mismatched sites yield no references",async()=>{
  const {run,post}=fixture()
  const store=website({"/":[
    "javascript:alert(1)", "https://other.example/test.jpg","https://user@brand.example/image.jpg",
    "http://localhost/image.jpg","/api/posts/p.jpg","/media/photo.jpg?secret=123",
    "/_next/image?url=https%3A%2F%2Fother.example%2Fproxy.jpg&amp;w=640","/media/placeholder.png",
    "/media/%2Fsecret.jpg","/cart/add.jpg","/media/test.svg",
  ].map(src=>'<img alt="მოტობლოკი" src="'+src+'">').join("")+
    '<a href="/p/item">მოტობლოკი</a><a href="/p/admin">მოტობლოკი</a>',
    "/p/item":new Response(null,{status:301,headers:{location:"/checkout"}})})
  assert.deepEqual(await editorImages(run,site,[post],store),[])
  assert.deepEqual(store.calls,[site+"/",site+"/p/item"])
  const local=website({"/":""},["127.0.0.1"])
  assert.deepEqual(await editorImages(run,site,[post],local),[])
  assert.deepEqual(await editorImages(run,"https://elsewhere.example",[post],local),[])
  assert.deepEqual(local.calls,[])
  const oversized=website({"/":new Response('<img alt="მოტობლოკი" src="/main.jpg">',{headers:{"content-length":"4000000","content-type":"text/html"}})})
  assert.deepEqual(await editorImages(run,site,[post],oversized),[])
})
