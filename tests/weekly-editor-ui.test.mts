import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import type { EditorDesk, EditorTurn } from "../src/lib/brand/weekly-editor"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import { recheckContext, recheckKeys, teamStatus } from "../src/infrastructure/postgres/editor-recheck"

const decisionMessage="გამოფენის თარიღი ჯერ დასადასტურებელია."
const extraMessage="ცალკე დავგეგმავთ კიდევ ერთ ჩანახატს."

test("an additional assignment crosses the private projection separately from real copy holds",async()=>{
  const posts={
    runId:"week",status:"ready",step:"ready",approvedAt:null,
    payload:{
      studioReview:true,studioReviewed:true,outline:{posts:[{},{}]},
      editorial:{confirmation:{unresolved:extraMessage,affectedChannels:["facebook"],
        impact:{scope:"additional",placements:[]}},briefs:{creative:"private brief"}},
      review:{issues:[{postKey:"p1",severity:"blocking",message:"private copy correction"}]},
    },
  } as unknown as PostsBatch
  const context=recheckContext(posts)
  assert.deepEqual(context.week,{message:extraMessage,keys:[],additional:true})
  const desk:EditorDesk={stage:"copy",turns:[],requests:[],internalCount:0,writable:true,
    texts:{total:2,available:1,approved:0,waiting:0,availableKeys:["p2"],approvedKeys:[],holds:{p1:"wording"}}}
  assert.deepEqual(recheckKeys(posts,desk.texts),["p1"])
  delete posts.payload.editorial
  const db={query:async()=>({rowCount:1})} as unknown as Parameters<typeof teamStatus>[0]
  await teamStatus(db,{id:"week",status:"ready"} as PlanningRun,posts,desk,context)
  assert.deepEqual(desk.weekDecision,context.week)
  assert.deepEqual(desk.recheck?.keys,["p1"])
  assert.equal(desk.recheck?.canStart,true)
  assert.doesNotMatch(JSON.stringify(desk),/private/)
})

test("a projected week retains its decision and only invites authors to fix independent copy issues",async()=>{
  const posts={
    runId:"week",status:"ready",step:"ready",approvedAt:null,
    payload:{
      studioReview:true,studioReviewed:true,outline:{posts:[{},{},{},{}]},
      editorial:{confirmation:{unresolved:decisionMessage},briefs:{creative:"private brief"}},
      review:{issues:[
        {postKey:"p1",severity:"blocking",message:decisionMessage},
        {postKey:"p2",severity:"blocking",message:decisionMessage},
        {postKey:"p2",severity:"blocking",message:"private second issue"},
        {postKey:"p3",severity:"blocking",message:"private copy issue"},
      ]},
    },
  } as unknown as PostsBatch
  const desk:EditorDesk={stage:"copy",turns:[],requests:[],internalCount:0,writable:true,
    texts:{total:4,available:1,approved:0,waiting:0,availableKeys:["p4"],approvedKeys:[],
      holds:{p1:"review",p2:"evidence",p3:"wording"}}}
  const original=structuredClone(desk.texts)
  const context=recheckContext(posts)
  assert.deepEqual(context.week,{message:decisionMessage,keys:["p1","p2"]})
  assert.deepEqual(recheckKeys(posts,desk.texts),["p3"])
  const projected=structuredClone(posts)
  delete projected.payload.editorial
  assert.deepEqual(recheckKeys(projected,desk.texts,context),["p3"])
  const db={query:async()=>({rowCount:1})} as unknown as Parameters<typeof teamStatus>[0]
  await teamStatus(db,{id:"week",status:"ready"} as PlanningRun,projected,desk,context)
  assert.deepEqual(desk.weekDecision,context.week)
  assert.deepEqual(desk.recheck?.keys,["p3"])
  assert.equal(desk.recheck?.canStart,true)
  assert.deepEqual(desk.texts,original)
  assert.doesNotMatch(JSON.stringify(desk),/private/)
  const onlyWeek=structuredClone(posts)
  onlyWeek.payload.review!.issues=onlyWeek.payload.review!.issues.filter(i=>i.postKey!=="p3")
  const pending=recheckContext(onlyWeek)
  delete onlyWeek.payload.editorial
  const heldDesk:EditorDesk={stage:"copy",turns:[],requests:[],internalCount:0,writable:true,
    texts:{total:4,available:2,approved:0,waiting:0,availableKeys:["p3","p4"],holds:{p1:"review",p2:"evidence"}}}
  await teamStatus(db,{id:"week",status:"ready"} as PlanningRun,onlyWeek,heldDesk,pending)
  assert.deepEqual(heldDesk.weekDecision,context.week)
  assert.equal(heldDesk.recheck,undefined)
  const approved={...posts,approvedAt:"2027-01-02T14:00:00.000Z"}
  assert.equal(recheckContext(approved).week,undefined)
  assert.deepEqual(recheckKeys(approved,desk.texts),[])
  const reviewing=structuredClone(posts)
  reviewing.payload.reviewProgress={completed:1,review:posts.payload.review!}
  const inReview=recheckContext(reviewing)
  delete reviewing.payload.reviewProgress
  delete reviewing.payload.editorial
  assert.deepEqual(recheckKeys(reviewing,desk.texts,inReview),[])
})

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
  assert.equal(doc.querySelector(main)?.textContent,"პოსტების ჩანაფიქრების მომზადება")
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
  assert.equal(doc.querySelector(main)?.textContent,"მონახაზების მომზადება")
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
  const reel=view.posts.items[1]!
  Object.assign(reel,{script:"",onScreenText:[],soundPlan:["0–3 წმ · სიჩუმე","3–6 წმ · ვაშლის ჩაკბეჩის ხმა."]})
  await refresh()
  assert.match(doc.querySelector(".op-copy-detail")!.textContent,/დაგეგმილი ხმა.*0–3 წმ · სიჩუმე.*3–6 წმ · ვაშლის ჩაკბეჩის ხმა/)
  assert.equal(doc.querySelector(".op-caption p")?.textContent,"ცალკე")
  Object.assign(reel,{script:"სცენა",onScreenText:["წარწერა"]})
  delete reel.soundPlan
  assert.match(doc.querySelector(".op-day:last-child")!.textContent,/ბარათი 1.*პირველი.*სახელოსნო.*სილუეტი/)
  assert.match(doc.querySelector(first)!.textContent,/გთხოვ შეცვალე/)
  // A team task is accessible once after the posts. It never advertises a
  // question, prevents accepting the words or approves a missing original.
  const optional:EditorDesk["requests"][number]={teamMaterial:true,text:"ორი ჩანახატი\nვიზუალის არჩევა გუნდს შეუძლია.",
    postKeys:["p1","p2"],photo:{id:"optional",website:true,illustration:true}}
  editor.requests=[optional]
  editor.texts={total:2,approved:0,available:2,waiting:2,approvedKeys:[],availableKeys:["p1","p2"]}
  await refresh()
  const postSummary='[data-phase="posts"] > summary'
  assert.match(doc.querySelector(postSummary)!.textContent,/მონახაზები განსახილველად/)
  assert.equal(doc.querySelector(".we-head .we-requests,.we-marker"),null)
  assert.doesNotMatch(doc.querySelector(".we-next")!.textContent,/ვიზუალური მასალა დასაზუსტებელია|პასუხის გაცემა|პასუხის მიწერა/)
  assert.equal(doc.querySelector(main)?.textContent,"ტექსტების დამტკიცება")
  assert.equal(doc.querySelectorAll(".we-materials .we-requests").length,1)
  assert.equal(doc.querySelector(".we-materials[open]"),null)
  assert.doesNotMatch(doc.querySelector(".we-materials")!.textContent,/რედაქტორის შეკითხვა|გამოყენების უფლება/)
  await click(".we-materials summary")
  await click(".we-materials .we-choices button:nth-child(3)")
  assert.equal(calls.at(-1)?.get("mode"),"illustration")
  assert.equal(calls.at(-1)?.get("requestId"),"optional")
  const failed:EditorTurn={id:"not-ready",stage:"copy",question:"ვარიანტი",status:"failed",
    material:{requestId:"optional",postKeys:["p1","p2"],mode:"illustration",uploaded:0}}
  editor.turns.push(failed)
  await refresh()
  assert.match(doc.querySelector(".we-materials[open] [role=alert]")!.textContent,/ისევ აირჩიო/)
  editor.turns.pop()
  // The first actual question still links to its original index, even if a
  // collapsed internal task comes before it.
  editor.requests=[{...optional,postKeys:["p1"]},{text:"სახელოსნო\nძველი აბრა შემოგრჩა?",postKeys:["p2"],teamMaterial:false,
    photo:{id:"owner",website:false,illustration:false}}]
  await refresh()
  assert.match(doc.querySelector(postSummary)!.textContent,/რედაქტორის შეკითხვა/)
  const real=doc.querySelector(".we-head .we-requests")!
  assert.match(real.id,/-request-1$/)
  assert.equal(real.querySelector("strong")?.textContent,"რედაქტორის შეკითხვა")
  assert.match(real.textContent,/ძველი აბრა/)
  assert.doesNotMatch(real.textContent,/გამოყენების უფლება/)
  assert.equal(doc.querySelectorAll(".we-marker").length,1)
  assert.match(doc.querySelector(".we-next")!.textContent,/1 პოსტისთვის/)
  await click(".we-next button:first-child")
  assert.equal(doc.activeElement,real)
  await click(".we-marker")
  assert.equal(doc.activeElement,real)
  // One choice for shared media, always reachable from either post.
  const photo={id:"req",website:true,illustration:true}
  editor.requests=[{text:"საერთო კადრი\nგვჭირდება ფოტო.",postKeys:["p1","p2"],photo}]
  editor.texts={total:2,approved:0,available:2,waiting:2,approvedKeys:[],availableKeys:["p1","p2"]}
  await refresh()
  assert.equal(doc.querySelectorAll(".we-requests").length,1)
  assert.equal(doc.querySelectorAll(".we-marker").length,2)
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="ready"]').length,2)
  await click(".we-next button:first-child")
  assert.equal(doc.activeElement,doc.querySelector(".we-requests"))
  await click(".we-marker")
  assert.equal(doc.activeElement,doc.querySelector(".we-requests"))
  assert.equal(doc.querySelector(main)?.textContent,"ტექსტების დამტკიცება")
  const options=".we-requests .we-choices button"
  const answer:EditorTurn={id:"photo-turn",stage:"copy",question:"ფოტოები არ მაქვს",status:"done",reply:"ვიპოვე ერთი ვარიანტი.",
    material:{requestId:"req",postKeys:["p1","p2"],mode:"unavailable",uploaded:0,
      sources:[{label:"ნიმუში",page:"https://example.org/p"},{label:"არასანდო",page:"javascript:alert(1)"}]}}
  editor.turns.push(answer)
  editor.requests[0]!.photo!.turnId=answer.id
  await click(options+":last-child")
  assert.deepEqual([...calls.at(-1)!.entries()].sort(),[["action","studio.editor-material"],["expected","t4"],
    ["id","brand"],["mode","unavailable"],["requestId","req"]])
  assert.match(doc.querySelector(".we-answered")!.textContent,/ვიპოვე ერთი ვარიანტი/)
  assert.equal(doc.querySelectorAll(".we-answer a").length,1)
  assert.equal(doc.querySelector(".we-answer a")?.getAttribute("href"),"https://example.org/p")
  assert.ok(!doc.querySelector(".we-answered details[open]"))
  await click(".we-answered summary")
  await click(options+":nth-child(2)")
  assert.equal(calls.at(-1)?.get("mode"),"website")
  await click(options+":nth-child(3)")
  assert.equal(calls.at(-1)?.get("mode"),"illustration")
  await click(options+":first-child")
  const file=doc.querySelector<HTMLInputElement>(".we-upload input[type=file]")!
  const chooseFiles=async(files:File[])=>act(async()=>{
    Object.defineProperty(file,"files",{value:files,configurable:true})
    file.dispatchEvent(new win.Event("change",{bubbles:true}))
  })
  const upload=".we-upload .cab-button"
  const jpg=new win.File(["a"],"a.jpg",{type:"image/jpeg"})
  await chooseFiles(Array(7).fill(jpg))
  assert.match(doc.querySelector(".we-upload [role=alert]")!.textContent,/6 ფოტო/)
  await chooseFiles([new win.File([new Uint8Array(8*1024*1024)],"b.png",{type:"image/png"}),jpg])
  assert.match(doc.querySelector(".we-upload [role=alert]")!.textContent,/8 მბ/)
  await chooseFiles([jpg,jpg])
  const consent=doc.querySelectorAll<HTMLInputElement>(".we-upload input[type=checkbox]")
  assert.equal(consent.length,2)
  assert.ok(doc.querySelector(upload+"[disabled]"))
  await act(async()=>{consent[0]!.click()})
  assert.ok(doc.querySelector(upload+"[disabled]"))
  await act(async()=>{consent[1]!.click()})
  assert.ok(!doc.querySelector(upload+"[disabled]"))
  await click(upload)
  const sent=calls.at(-1)!
  assert.equal(sent.get("action"),"studio.editor-material")
  assert.equal(sent.get("mode"),"upload")
  assert.equal(sent.get("rights"),"yes")
  assert.equal(sent.get("analysis"),"yes")
  assert.equal(sent.getAll("photo").length,2)
  answer.action="apply"
  answer.material!.postKeys=["p2"]
  editor.texts={total:2,approved:0,available:1,waiting:2,approvedKeys:[],availableKeys:["p1"],holds:{p2:"proposal"}}
  await refresh()
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="waiting"]').length,1)
  assert.equal(doc.querySelector(".we-requests .we-choices"),null)
  assert.match(doc.querySelector(".we-signoff")!.textContent,/1 პოსტის/)
  assert.match(doc.querySelector(".we-next")!.textContent,/1 პოსტზე რედაქტორი შენს გადაწყვეტილებას/)
  assert.match(doc.querySelector(".we-eligible")!.textContent,/რომელ პოსტებს ვამტკიცებ/)
  assert.equal(doc.querySelectorAll(".we-eligible li").length,1)
  assert.match(doc.querySelector(".op-signoff")!.textContent,/შენი გადაწყვეტილება/)
  editor.texts.holds={p2:"review"}
  await refresh()
  assert.match(doc.querySelector(".op-signoff")!.textContent,/რედაქტორმა ტექსტი/)
  assert.match(doc.querySelector(".we-next")!.textContent,/შენგან პასუხს არ ველოდებით/)
  delete answer.action
  editor.texts={total:2,approved:2,available:0,waiting:2,approvedKeys:["p1","p2"],availableKeys:[]}
  photo.website=photo.illustration=false
  await click(main)
  assert.equal(calls.at(-1)?.get("action"),"studio.editor-texts")
  assert.equal(calls.at(-1)?.get("approved"),"yes")
  assert.equal(doc.querySelector(main),null)
  assert.match(doc.querySelector(".we-next")!.textContent,/ყველა ტექსტი დამტკიცებულია.*2 პოსტისთვის/)
  assert.equal(doc.querySelectorAll(options).length,2)
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="approved"]').length,2)
  editor.turns.pop()
  delete editor.texts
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
  // A team handoff is its own operation. The server chooses the posts, never
  // the client, and a refresh must never repeat the request.
  view.posts.approved=false
  editor.blocked=true
  editor.turns=[]
  editor.texts={total:2,available:0,approved:0,waiting:0,availableKeys:[],approvedKeys:[],holds:{p1:"review",p2:"review"}}
  editor.weekDecision={message:decisionMessage,keys:["p1","p2"]}
  view.token="weekly-decision"
  await refresh()
  assert.equal(doc.body.textContent!.split(decisionMessage).length-1,1)
  assert.equal(doc.querySelector(".we-recheck > button.cab-button"),null)
  assert.doesNotMatch(doc.body.textContent!,/გუნდს გადავამოწმებინოთ/)
  assert.equal(doc.querySelector(main),null)
  editor.blocked=false
  editor.weekDecision={message:extraMessage,keys:[],additional:true}
  editor.texts={total:2,available:2,approved:0,waiting:0,availableKeys:["p1","p2"],approvedKeys:[],holds:{}}
  view.token="extra-assignment"
  await refresh()
  assert.equal(doc.body.textContent!.split(extraMessage).length-1,1)
  assert.equal(doc.body.textContent!.split("დამატებითი დავალება").length-1,1)
  assert.doesNotMatch(doc.body.textContent!,/კვირის გეგმა დასაზუსტებელია|კვირის გეგმაში დასაზუსტებელია|გუნდს გადავამოწმებინოთ/)
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="ready"]').length,2)
  assert.ok(doc.querySelector(main))
  editor.blocked=true
  delete editor.weekDecision
  const ready=Array.from({length:7},(_,i)=>"p"+(i+3))
  view.posts.items.push(...ready.map(postKey=>({...view.posts!.items[0]!,postKey,date:"2027-01-07",title:"მზადაა "+postKey})))
  editor.texts={total:9,available:7,approved:0,waiting:0,availableKeys:ready,approvedKeys:[],holds:{p1:"review",p2:"evidence"}}
  editor.recheck={state:"available",keys:["p1","p2"],resolved:[],failed:[],unresolved:[],canStart:true}
  view.token="recheck1"
  await refresh()
  const start=".we-recheck > button.cab-button"
  const row=".we-recheck li button"
  assert.equal(doc.querySelectorAll(row).length,2)
  assert.match(doc.querySelector(row)!.textContent,/Facebook/)
  assert.equal(doc.querySelectorAll(".we-eligible li").length,7)
  assert.equal(doc.querySelectorAll(start).length,1)
  assert.equal(doc.querySelector(start)?.textContent,"გუნდს გადავამოწმებინოთ")
  await click(".we-next button")
  assert.equal(doc.activeElement,doc.querySelector(".we-recheck"))
  await click(row)
  assert.equal(doc.activeElement,doc.querySelector(".op-written"))
  const check:EditorTurn={id:"check",stage:"copy",status:"pending",question:"INTERNAL assignment",team:true}
  editor.turns.push(check)
  editor.recheck.state="pending";editor.recheck.canStart=false
  view.token="recheck2"
  await act(async()=>{
    const button=doc.querySelector<HTMLButtonElement>(start)!
    button.click()
    button.click()
  })
  assert.deepEqual([...calls.at(-1)!.entries()].sort(),[["action","studio.editor-recheck"],["expected","recheck1"],["id","brand"]])
  assert.equal(doc.querySelector(main),null)
  assert.equal(doc.querySelector(start),null)
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="ready"]').length,7)
  assert.match(doc.querySelector(".we-recheck")!.textContent,/გუნდი ამოწმებს 2 პოსტს/)
  assert.doesNotMatch(doc.body.textContent,/INTERNAL|რედაქტორი პასუხს ამზადებს|შენგან პასუხს არ ველოდებით/)
  await refresh()
  assert.equal(calls.filter(c=>c.get("action")==="studio.editor-recheck").length,1)
  check.status="failed"
  editor.recheck.state="failed";editor.recheck.failed=["p1","p2"];editor.recheck.canStart=true
  await refresh()
  assert.match(doc.querySelector(".we-recheck")!.textContent,/გადამოწმება ვერ დასრულდა/)
  assert.equal(doc.querySelector(start)?.textContent,"ხელახლა გადავამოწმებინოთ")
  assert.doesNotMatch(doc.body.textContent,/INTERNAL|შეტყობინება ხელახლა გაგზავნო/)
  editor.turns.push({id:"retry",stage:"copy",team:true,question:"INTERNAL review",status:"done",action:"restore",applied:true,
    reply:"პირველი პოსტი გადავამოწმეთ."})
  editor.recheck={state:"done",keys:["p1","p2"],resolved:["p2"],failed:[],canStart:false,
    unresolved:[{key:"p1",reason:"თარიღის დამადასტურებელი წყარო ვერ ვიპოვეთ.",question:"რომელ დღეს იწყება გამოფენა?"}]}
  const retry=editor.turns.at(-1)!
  const previous={channel:"facebook",caption:"ცალკე",script:"ძველი სცენა",onScreenText:["წარწერა","წაიშალა"],frames:[]}
  retry.teamCheck=editor.recheck
  retry.teamBefore={
    p1:{variants:[{...previous,channel:"instagram",caption:"INTERNAL unresolved"}]},
    p2:{variants:[{...previous,channel:"instagram",caption:"INTERNAL wrong channel"},previous]},
  }
  editor.texts.holds={p1:"review"}
  editor.texts.available=8
  editor.texts.availableKeys=[...ready,"p2"]
  await click(start)
  assert.equal(calls.at(-1)?.get("action"),"studio.editor-recheck")
  assert.equal(doc.querySelectorAll(".we-eligible li").length,8)
  assert.equal(doc.querySelector(start),null)
  assert.match(doc.querySelector(".op-written")!.textContent,/გადამოწმებულია · მონახაზი მზადაა/)
  assert.equal(doc.querySelectorAll(".we-changes").length,1)
  assert.equal(doc.querySelector(".we-changes summary")?.textContent,"რა შეიცვალა?")
  assert.deepEqual([...doc.querySelectorAll(".we-changes dd")].map(node=>node.textContent),["ძველი სცენა","წაიშალა"])
  assert.match(doc.querySelector(".we-changes")!.textContent,/წარწერა 2 · ამოღებულია/)
  assert.match(doc.querySelector(".we-recheck")!.textContent,/რომელ დღეს იწყება გამოფენა/)
  assert.match(doc.querySelector(".we-next")!.textContent,/რედაქტორს შენთან შეკითხვა აქვს/)
  assert.doesNotMatch(doc.body.textContent,/INTERNAL|შენგან პასუხს არ ველოდებით/)
  assert.match(doc.querySelector(top)!.textContent,/გუნდის გადამოწმება.*წინა ვერსიის აღდგენა/)
  // A retry on the other post never hides this accepted comparison.
  const firstCheck=editor.recheck
  editor.recheck={...firstCheck,keys:["p1"],resolved:[]}
  editor.turns.push({id:"next-post",team:true,stage:"copy",status:"done",teamCheck:editor.recheck,question:""})
  await refresh()
  assert.equal(doc.querySelectorAll(".we-changes").length,1)
  assert.deepEqual([...doc.querySelectorAll(".we-changes dd")].map(node=>node.textContent),["ძველი სცენა","წაიშალა"])
  assert.match(doc.querySelector(".op-written")!.textContent,/გადამოწმებულია · მონახაზი მზადაა/)
  assert.doesNotMatch(doc.body.textContent,/INTERNAL/)
  editor.turns.pop()
  editor.recheck=firstCheck
  await refresh()
  await click(".we-recheck li:last-child button")
  const questionPost=".op-day:nth-child(2) .op-written"
  assert.match(doc.querySelector(questionPost)!.textContent,/თარიღის დამადასტურებელი წყარო.*რომელ დღეს იწყება/)
  assert.equal(doc.activeElement,doc.querySelector(questionPost+" .rs-talk-toggle"))
  assert.equal(doc.activeElement?.getAttribute("aria-expanded"),"true")
  assert.equal((await send(questionPost+" .we-post","ხუთშაბათს.")).get("postKey"),"p1")
  editor.recheck={...editor.recheck,resolved:["p1","p2"],unresolved:[]}
  retry.teamCheck=editor.recheck
  retry.teamBefore.p1={variants:[{channel:"instagram",caption:"ძველი აღწერა",frames:[{heading:"პირველი",body:"ძველი ბარათი"}],script:"",onScreenText:[]}]}
  editor.texts.holds={};editor.texts.available=9;editor.texts.availableKeys=[...ready,"p1","p2"]
  await refresh()
  assert.match(doc.querySelector(".we-recheck")!.textContent,/გუნდმა გადაამოწმა და განაახლა 2 პოსტის ტექსტი.*წინა ვერსიის აღდგენა/)
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="ready"]').length,9)
  assert.equal(doc.querySelectorAll('.op-signoff[data-phase="approved"]').length,0)
  assert.deepEqual([...doc.querySelectorAll(questionPost+" .we-changes dd")].map(node=>node.textContent),["ძველი აღწერა","ძველი ბარათი"])
  retry.restored=true
  await refresh()
  assert.equal(doc.querySelector(".we-changes"),null)
  assert.ok(!calls.some(c=>["studio.approve","studio.write","studio.posts"].includes(String(c.get("action")))))
})
