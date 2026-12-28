import test from "node:test"
import assert from "node:assert/strict"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {OriginalVideos,VideoEditor,uploadVideo,processVideo,type Video} from "../src/app/cabinet/original-videos"
import type {Placement} from "../src/lib/brand/week"

const row:Video={id:"c9696be4-18b7-4747-9206-38d2f1588215",title:"სახელოსნო",seconds:15,audio:true,aiGenerated:false,analysis:null}
const placement:Placement={date:"2026-12-29",title:"ხელით დამზადებული ჭიქა",why:"მომზადების გზა",channel:"instagram",format:"reel",videoSource:"original"}

test("week requests a real clip and gives an alternative without committing a charge or post",()=>{
  const html=renderToStaticMarkup(createElement(OriginalVideos,{mode:"week",brand:"b",placement}))
  for(const part of [placement.title,placement.why,"ფოტო","დანარჩენი გეგმა","კრედიტები არ ჩამოგეჭრება","ცალკე დადასტურება"])assert.ok(html.includes(part),part)
  assert.doesNotMatch(html,/video src|<form|googleapis|გამოაქვეყნე/i)
})
test("private review, editorial flags and channel-specific copy have distinct controls",()=>{
  const view=(video:Video,p=placement)=>renderToStaticMarkup(createElement(VideoEditor,{
    row:video,placement:p,destinations:["facebook-reel","instagram-reel","instagram-video_story"],
    busy:false,analyze:()=>assert.fail(),draft:()=>assert.fail(),
  }))
  const fresh=view(row)
  assert.match(fresh,/Google-ს/)
  assert.match(fresh,/disabled="">ვიდეოს შეფასება/)
  assert.match(fresh,/disabled="">პირადი მონახაზის შექმნა/)
  const result={...row,analysis:{hold:true,summary:"კადრი",recommendation:"შეამოწმე დეტალი",facebook:"ვრცელი ტექსტი",instagram:"მოკლე ტექსტი"}}
  const ig=view(result)
  assert.match(ig,/role="alert"/)
  assert.match(ig,/მოკლე ტექსტი/)
  assert.doesNotMatch(ig,/ვრცელი ტექსტი|Google-ს/)
  assert.match(view(result,{...placement,channel:"facebook"}),/ვრცელი ტექსტი/)
  assert.doesNotMatch(view(result,{...placement,format:"video_story"}),/<textarea|მოკლე ტექსტი|ვრცელი ტექსტი/)
  assert.doesNotMatch(view(result,{...placement,channel:"linkedin",format:"video"}),/პირადი მონახაზის შექმნა/)
})
test("upload sends ordered bounded fragments, defers work and never auto-submits analysis or a draft",async t=>{
  const calls:string[]=[],sizes:number[]=[],progress:number[]=[]
  const file=new File([new Uint8Array(1024*1024+11)],"private.mov",{type:"video/quicktime"})
  const signal=new AbortController().signal
  t.mock.method(globalThis,"fetch",async (path:string,options:RequestInit)=>{
    const url=new URL(path,"https://app.unda.pro"),q=url.searchParams
    assert.equal(url.pathname,"/cabinet/brand")
    assert.equal(q.get("brand"),"a&b")
    assert.equal(options.redirect,"error")
    assert.equal(options.cache,"no-store")
    const op=q.get("original")!
    calls.push(op)
    if(op==="begin"){
      assert.deepEqual(JSON.parse(String(options.body)),{size:file.size,title:"სახელოსნო",aiGenerated:false,rights:true})
      return Response.json({id:row.id})
    }
    if(op==="chunk"){
      assert.equal(q.get("id"),row.id)
      assert.equal(q.get("index"),String(sizes.length))
      assert.ok(options.body instanceof Blob)
      sizes.push(options.body.size)
      return Response.json({ok:true})
    }
    if(op==="finish"){
      assert.deepEqual(JSON.parse(String(options.body)),{id:row.id})
      return Response.json({pending:true},{status:202})
    }
    assert.equal(op,"status")
    assert.equal(options.method,undefined)
    assert.equal(q.get("task"),"finish")
    assert.equal(q.get("id"),row.id)
    return Response.json({video:row})
  })
  await assert.rejects(uploadVideo("a&b",file,row.title,false,false,signal,()=>{}),/უფლება/)
  await assert.rejects(uploadVideo("a&b",new File(["x"],"wrong.txt"),row.title,false,true,signal,()=>{}),/MP4/)
  assert.equal(calls.length,0)
  const result=await uploadVideo("a&b",file,row.title,false,true,signal,n=>progress.push(n))
  assert.deepEqual(calls,["begin","chunk","chunk","chunk","finish","status"])
  assert.deepEqual(progress,[49,99,100])
  assert.deepEqual(sizes,[524288,524288,11])
  assert.deepEqual(result,row)
})
test("an uncertain analysis is not repeated and cancellation interrupts status polling",async t=>{
  const ctrl=new AbortController()
  let attempts=0
  t.mock.method(globalThis,"fetch",async()=>{
    attempts++
    if(attempts===1)return Response.json({error:"სერვისის შეცდომა"},{status:503})
    ctrl.abort()
    return Response.json({pending:true},{status:202})
  })
  const send=()=>processVideo("a","analyze",{id:row.id,context:"",consent:true},ctrl.signal)
  await assert.rejects(send(),/სერვისის შეცდომა/)
  assert.equal(attempts,1)
  await assert.rejects(send(),{name:"AbortError"})
  assert.equal(attempts,2)
})
test("a rejected fragment stops the transfer before finish",async t=>{
  const calls:string[]=[]
  t.mock.method(globalThis,"fetch",async (path:string)=>{
    const op=new URL(path,"https://app.unda.pro").searchParams.get("original")!
    calls.push(op)
    return op==="begin"?Response.json({id:row.id}):Response.json({error:"ატვირთვა შეწყდა"},{status:409})
  })
  const file=new File([new Uint8Array(524289)],"video.mp4")
  await assert.rejects(uploadVideo("brand",file,row.title,true,true,new AbortController().signal,()=>{}),/ატვირთვა შეწყდა/)
  assert.deepEqual(calls,["begin","chunk"])
})
