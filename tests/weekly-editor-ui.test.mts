import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import type { EditorTurn } from "../src/lib/brand/weekly-editor"

test("weekly dialogue follows the shown post after sorting, separates copy from production and gates mutations",async t=>{
  const dom=new JSDOM("<div id='root'></div>",{url:"https://app.unda.pro/cabinet?tab=week"})
  const win=dom.window
  const doc=win.document
  const calls:FormData[]=[]
  let conflict=false
  const view:StudioSnapshot={
    token:"t1",week:"2027-01-04",
    study:{id:"s",revision:1,status:"confirmed",summary:"",questions:[],prices:0,goals:[],error:null},
    strategy:{id:"d",revision:1,status:"approved",objective:"გაიცნონ მასალა.",rationale:"",error:null,canTalk:true},
    plan:{id:"w",version:1,status:"ready",objective:"სწორი არჩევანი.",directions:[],error:null},
    editor:{stage:"plan",turns:[],requests:[],internalCount:0,writable:true},
    posts:null,
  }
  const editor=view.editor!
  const globals={
    window:win,document:doc,self:win,navigator:win.navigator,FormData:win.FormData,IS_REACT_ACT_ENVIRONMENT:true,
    async fetch(url:string,options:{body:FormData}){
      assert.equal(url,"/cabinet/brand")
      calls.push(options.body)
      return conflict ? Response.json({message:"განაახლე შედეგი."},{status:409}) : Response.json(view)
    },
  }
  const old=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,value] of Object.entries(globals))Object.defineProperty(globalThis,k,{value,configurable:true})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    win.close()
    for(const [k,d] of old)if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k)
  })
  const click=async(selector:string)=>act(async()=>{
    const b=doc.querySelector<HTMLElement>(selector)
    assert.ok(b,selector)
    b.click()
  })
  const send=async(selector:string,message:string)=>{
    await act(async()=>{
      const el=doc.querySelector<HTMLTextAreaElement>(selector+" textarea[name=comment]")!
      el.value=message
      el.dispatchEvent(new win.Event("input",{bubbles:true}))
    })
    await click(selector+" button[type=submit]")
    return calls.at(-1)!
  }
  const main=".rs-session > form button[type=submit]"
  const top=".we-head .we-chat"
  const first=".op-day:first-child .we-post"
  const refresh=async()=>click(".rs-toolbar .cab-tool")
  await act(async()=>root.render(createElement(ResearchStudio,{brandId:"brand",tab:"week",enabled:true,inline:true})))
  await act(async()=>{await new Promise(r=>setTimeout(r,60))})
  assert.equal(doc.querySelector(main)?.textContent,"პოსტების მონახაზების მომზადება")
  assert.equal(doc.querySelector(top+" .rs-talk-toggle")?.textContent,"რედაქტორთან საუბარი")
  await click(top+" .rs-talk-toggle")
  assert.ok(doc.querySelector(top+' button[aria-label="ქართულად კარნახი"]'))
  assert.ok(doc.querySelector(top+' input[type=file]'))
  assert.ok(!doc.querySelector('.rs-director:not(.we-chat)'))
  editor.turns.push({id:"p",stage:"plan",question:"რა არის მიზანი?",status:"done",decision:"answer",reply:"სწორი არჩევანი."})
  view.token="t2"
  const week=await send(top,"რა არის მიზანი?")
  assert.deepEqual([...week.entries()].sort(),[["action","studio.editor"],["comment","რა არის მიზანი?"],["expected","t1"],["id","brand"]])

  editor.stage="outline"
  view.posts={status:"review",items:[],notes:[],tasks:[],error:null,presentation:{
    version:1,week:view.week,brand:"სახელოსნო",lead:"იდეები",goal:"განვიხილოთ.",channels:[],
    items:[
      {postKey:"p1",date:"2027-01-06",channel:"instagram",title:"სათაური",format:"carousel",why:"პირველი"},
      {postKey:"p2",date:"2027-01-04",channel:"facebook",title:"სათაური",format:"video",why:"მეორე"},
    ],
  }}
  await refresh()
  assert.equal(doc.querySelectorAll(".we-post").length,2)
  assert.equal(doc.querySelector(main)?.textContent,"ტექსტების მომზადება")
  await click(first+" .rs-talk-toggle")
  const turn:EditorTurn={id:"turn",postKey:"p2",stage:"outline",title:"სათაური",question:"გთხოვ შეცვალე.",status:"pending"}
  editor.turns.push(turn)
  view.token="t3"
  const body=await send(first,"გთხოვ შეცვალე.")
  assert.equal(body.get("postKey"),"p2")
  assert.equal(body.get("expected"),"t2")
  assert.match(doc.querySelector(first)!.textContent,/რედაქტორი ამზადებს/)
  assert.equal(doc.querySelector(main),null)
  Object.assign(turn,{status:"done",decision:"change",action:"apply",preview:[{title:"ახალი სათაური",text:"ვარიანტი"}]})
  await refresh()
  assert.match(doc.querySelector(first)!.textContent,/ახალი სათაური.*ვარიანტი/)
  assert.doesNotMatch(doc.querySelector(".op-day:last-child .we-post")!.textContent,/ვარიანტი/)
  assert.equal(doc.querySelector(main),null)
  turn.action="restore";turn.applied=true
  view.token="t4"
  await click(first+" .rs-director-reply button")
  assert.equal(calls.at(-1)!.get("action"),"studio.editor-apply")
  assert.equal(calls.at(-1)!.get("turnId"),"turn")
  assert.equal(calls.at(-1)!.get("expected"),"t3")
  delete turn.action;turn.restored=true
  await click(first+" .rs-director-reply button")
  assert.equal(calls.at(-1)!.get("action"),"studio.editor-restore")
  assert.equal(calls.at(-1)!.get("expected"),"t4")
  assert.match(doc.querySelector(first)!.textContent,/აღდგენილია/)

  editor.stage="copy"
  editor.internalCount=43
  editor.requests=[{text:"შეგიძლია ფოტო მოგვაწოდო?",postKeys:["p1"]}]
  view.posts={status:"ready",items:[{postKey:"p1",date:"2027-01-06",channel:"instagram",format:"carousel",title:"სათაური",
    caption:"აღწერა",copy:"INTERNAL text",visual:"INTERNAL brief",visualPreview:"სილუეტი",
    frames:[{heading:"პირველი",body:"სახელოსნო"}]},
    {postKey:"p2",date:"2027-01-04",channel:"facebook",format:"video",title:"სათაური",
      caption:"ცალკე",copy:"PRIVATE",visual:"INTERNAL",script:"სცენა",onScreenText:["წარწერა"]}
  ],tasks:["INTERNAL task"],notes:["INTERNAL note"],decisions:["INTERNAL decision"],error:null}
  await refresh()
  assert.equal(doc.querySelector(main),null)
  assert.doesNotMatch(doc.body.textContent,/INTERNAL|PRIVATE|43 საკითხი/)
  assert.match(doc.querySelector(".we-requests")!.textContent,/შეგიძლია ფოტო მოგვაწოდო/)
  assert.equal(doc.querySelector(".op-caption p")?.textContent,"ცალკე")
  assert.match(doc.querySelector(".op-copy-detail")!.textContent,/სცენა.*ეკრანზე გამოსატანი ტექსტი.*წარწერა/)
  assert.match(doc.querySelector(".op-day:last-child")!.textContent,/ბარათი 1.*პირველი.*სახელოსნო.*სილუეტი/)
  assert.match(doc.querySelector(first)!.textContent,/გთხოვ შეცვალე/)
  editor.requests=[]
  view.posts.tasks=[]
  await refresh()
  assert.equal(doc.querySelector(main),null)
  editor.internalCount=0;editor.blocked=true
  await refresh()
  assert.equal(doc.querySelector(main),null)
  editor.blocked=false
  await refresh()
  assert.equal(doc.querySelector(main)?.textContent,"გეგმისა და ტექსტების დამტკიცება")
  await click(first+" .rs-talk-toggle")
  const offered:EditorTurn={id:"x",stage:"copy",postKey:"p2",title:"წერილი",question:"შეცვალეთ პირველი სიტყვა.",
    status:"done",reply:"გადავაკეთეთ შესავალი.",decision:"change",action:"apply",preview:[{title:"ტექსტი",text:"შესავალი"}]}
  editor.turns.push(offered)
  await send(first,offered.question)
  assert.ok(!doc.querySelector(main))
  delete offered.action;offered.dismissed=true
  await click(first+" div[aria-live] .rs-director-reply button.cab-tool")
  assert.equal(calls.at(-1)!.get("action"),"studio.editor-dismiss")
  assert.equal(calls.at(-1)!.get("turnId"),"x")
  assert.match(doc.querySelector(first)!.textContent,/აღარ მოქმედებს/)
  assert.equal(doc.querySelector(main)?.textContent,"გეგმისა და ტექსტების დამტკიცება")
  conflict=true
  await send(first,"შენახული შეტყობინება")
  assert.match(doc.querySelector(first+" [role=alert]")!.textContent,/განაახლე შედეგი/)
  assert.equal(doc.querySelector<HTMLTextAreaElement>(first+" textarea[name=comment]")!.value,"შენახული შეტყობინება")
  conflict=false
  await click(first+" [role=alert] button")
  assert.equal(calls.at(-1)?.get("action"),"studio.read")
  assert.equal(doc.querySelector<HTMLTextAreaElement>(first+" textarea[name=comment]")!.value,"შენახული შეტყობინება")
  view.posts.approved=true
  await refresh()
  assert.ok(doc.querySelector(first+" textarea[name=comment]"))
  assert.equal(doc.querySelector(main),null)
  assert.ok(!calls.some(c=>["studio.approve","studio.write","studio.posts"].includes(String(c.get("action")))))
})
