import assert from "node:assert/strict"
import test, {type TestContext} from "node:test"
import {act,createElement,StrictMode} from "react"
import {JSDOM} from "jsdom"
import {ReelDirector,type ReelItem,type ReelSnapshot} from "../src/app/cabinet/reel-director"

const direction:NonNullable<ReelItem["direction"]>={
  anchor:"ლურჯი ხაზი",shots:[{seconds:10,visual:"თიხა",sound:"ქარი"}],
  delivery:"მშვიდად",voice:"დაბალი",speech:"გამარჯობა",signature:"შუქი",review:"დარჩა ჟესტი?",
}

async function fixture(t:TestContext,simulateFailures=false){
  const dom=new JSDOM('<form><textarea id="weekly-copy">კვირის ჩანაწერი</textarea><input name="visual" value="asset"></form><div id="root"></div>',{url:"https://app.unda.pro/cabinet"})
  const w=dom.window,doc=w.document
  const target=doc.getElementById("root")!
  const commands:Array<Record<string,unknown>>=[]
  const reads:string[]=[]
  const row:ReelItem={
    id:"reel.1",createdAt:"2026-12-26T00:00:00Z",concept:"კვირის ჩანაწერი",photoId:"asset",state:"queued",
    direction:null,flowPrompt:"",feedback:"",observation:"",audience:"",costUsd:null,failure:null,chargedCredits:0,
    inspection:null,inspectionNote:null,audio:null,
  }
  const balance={availableCredits:19,periodEnd:"2027-02-12T00:00:00Z",continues:false}
  const view:ReelSnapshot={budget:balance,concepts:[{concept:"ჭიქები",goal:"სურვილი"}],items:[],signature:"",voice:"",flowVoice:""}
  let lost=simulateFailures,spentElsewhere=simulateFailures
  const timers=new Set<()=>void>()
  const nativeTimer=setTimeout,nativeClear=clearTimeout
  const globals={window:w,document:doc,navigator:w.navigator,self:w,IS_REACT_ACT_ENVIRONMENT:true,
    setTimeout(fn:()=>void,ms:number,...args:unknown[]){
      if(ms!==6000)return nativeTimer(fn,ms,...args)
      timers.add(fn)
      return fn
    },
    clearTimeout(timer:ReturnType<typeof setTimeout>|(()=>void)){
      if(typeof timer==="function")timers.delete(timer)
      else nativeClear(timer)
    },
    async fetch(url:string,options:RequestInit){
      if(options.method!=="POST"){
        reads.push(url)
        if(url.endsWith("brand=b"))return new Response(null,{status:403})
        return Response.json(view)
      }
      assert.equal(url,"/cabinet/brand?reel=action")
      const body=JSON.parse(String(options.body))
      commands.push(body)
      if(body.action==="profile")view.flowVoice=body.flowVoice
      if(body.action==="direct"){
        if(lost){lost=false;throw Error("lost response")}
        row.photoId=body.photoIds?.[0]??null
        row.photoIds=body.photoIds??[]
        view.items=[row]
      }
      if(body.action==="references")view.weekly=(view.weekly??[]).filter(brief=>brief.id!==body.id)
      if(body.action==="render"){
        if(spentElsewhere){
          spentElsewhere=false
          return new Response(null,{status:402})
        }
        if(body.photoIds){row.photoId=body.photoIds[0];row.photoIds=body.photoIds}
        row.state="render"
      }
      if(body.action==="feedback")row.feedback=body.feedback
      if(body.action==="inspect")row.inspection="queued"
      return Response.json(view)
    },
  }
  const original=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,value] of Object.entries(globals))Object.defineProperty(globalThis,k,{configurable:true,value})
  // React DOM probes input event support on first import.
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(target)
  t.after(async()=>{
    await act(async()=>root.unmount())
    dom.window.close()
    for(const [k,d] of original)if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k)
  })
  const render=async(brand:string)=>{
    await act(async()=>root.render(createElement(StrictMode,null,createElement(ReelDirector,{brand,concept:"initial",attached:[]}))))
    await act(async()=>{await new Promise(resolve=>nativeTimer(resolve,20))})
  }
  const button=(text:string)=>{
    const b=[...target.querySelectorAll("button")].find(el=>el.textContent?.includes(text))
    assert.ok(b,text)
    return b
  }
  const click=async(text:string)=>act(async()=>button(text).click())
  const consent=()=>target.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  const agree=async()=>act(async()=>consent().click())
  const tick=async()=>act(async()=>{
    assert.equal(timers.size,1)
    for(const fn of timers){timers.delete(fn);fn()}
  })
  const refresh=()=>click("სტატუსის განახლება")
  const photo=(index:number,scope:Element=target)=>{
    const b=scope.querySelector(`.reel-photos img[alt="ფოტო ${index}"]`)?.closest("button")
    assert.ok(b,"photo "+index)
    return b
  }
  const pick=async(index:number,scope:Element=target)=>act(async()=>photo(index,scope).click())
  return {w,target,commands,reads,row,balance,view,timers,render,button,click,consent,agree,tick,refresh,photo,pick}
}

test("reels require distinct approvals, replay the same uncertain request and isolate brand history",async t=>{
  const {w,target,commands,reads,row,balance,timers,render,button,click,consent,agree,tick,refresh}=await fixture(t,true)
  await render("brand:a")
  assert.deepEqual(reads,["/cabinet/brand?reel=list&brand=brand%3Aa"])
  assert.equal(commands.length,0)
  assert.equal(button("სცენარის მომზადება").disabled,true)
  await agree()
  const menu=target.querySelector<HTMLSelectElement>(".reel-fold select")!
  assert.equal(menu.options.length,31)
  await act(async()=>{menu.value="Charon";menu.dispatchEvent(new w.Event("change",{bubbles:true}))})
  assert.equal(consent(),null,"unsaved profile changes cannot implicitly alter a paid request")
  await click("ხელწერის შენახვა")
  assert.deepEqual(commands[0],{brand:"brand:a",action:"profile",flowVoice:"Charon",signature:"",voice:""})
  assert.equal(consent().checked,false)
  await click("კვირის ჩანაწერის გადმოტანა")
  await agree()
  await click("არჩევა")
  assert.equal(consent().checked,false)
  await agree()
  await click("სცენარის მომზადება")
  assert.ok(target.querySelector("[role=alert]"))
  assert.equal(button("სცენარის მომზადება").disabled,true)
  await refresh()
  await agree()
  await act(async()=>{const b=button("სცენარის მომზადება");b.click();b.click()})
  assert.equal(commands.length,3)
  assert.equal(commands[1]?.requestId,commands[2]?.requestId)
  assert.ok(commands[1]?.requestId)
  assert.equal(commands[1]?.approve,true)
  assert.equal(commands[1]?.concept,"კვირის ჩანაწერი")
  assert.deepEqual(commands[1]?.photoIds,["asset"])
  assert.deepEqual(commands[2]?.photoIds,["asset"])
  assert.equal(commands[1]?.photoId,undefined)
  row.state="script"
  row.direction=direction
  row.flowPrompt="Test prompt"
  await tick()
  assert.equal(timers.size,0)
  assert.match(target.textContent!,/ლურჯი ხაზი/)
  assert.equal(button("ვიდეოს შექმნა").disabled,true)
  assert.match(target.textContent!,/კიდევ 1 კრედიტი/)
  assert.match(target.textContent!,/გამოწერის გაგრძელების შემთხვევაში/)
  assert.equal(consent().disabled,true)
  assert.equal(commands.length,3)
  balance.availableCredits=20
  await refresh()
  assert.match(button("ვიდეოს შექმნა").textContent!,/20 კრედიტი/)
  await agree()
  await click("ვიდეოს შექმნა")
  assert.match(target.textContent!,/საკმარისი კრედიტი აღარ არის/)
  assert.match(target.textContent!,/ლურჯი ხაზი/)
  assert.equal(timers.size,0)
  await refresh()
  assert.equal(consent().checked,false)
  await agree()
  await click("ვიდეოს შექმნა")
  assert.deepEqual(commands.at(-1),{action:"render",brand:"brand:a",id:row.id,approve:true,credits:20})
  row.state="ready"
  row.costUsd=0.73
  row.chargedCredits=20
  balance.availableCredits=0
  await tick()
  assert.match(target.textContent!,/ჩამოიჭრა 20 კრედიტი/)
  assert.doesNotMatch(target.textContent!,/0\.73/)
  const video=target.querySelector("video")!
  assert.equal(video.getAttribute("src"),"/cabinet/brand?reel=video&brand=brand%3Aa&id=reel.1")
  assert.equal(video.autoplay,false)
  assert.equal(button("ვიდეოს შეფასება").disabled,true)
  await agree()
  await click("ვიდეოს შეფასება")
  assert.deepEqual(commands.at(-1),{action:"inspect",brand:"brand:a",id:row.id,approve:true})
  row.inspection="done";row.inspectionNote="შესაძლოა, ხაზი ვერ გამოჩნდა."
  row.observation="ლურჯი ხაზი ჩანს"
  await tick()
  assert.match(target.textContent!,/შესაძლოა, ხაზი ვერ გამოჩნდა/)
  assert.equal(target.querySelector<HTMLTextAreaElement>(".reel-preview textarea")!.value,"ლურჯი ხაზი ჩანს")
  assert.equal(consent(),null)
  assert.equal(commands.length,6)
  const preference=target.querySelectorAll<HTMLTextAreaElement>(".reel-preview textarea")[1]!
  await act(async()=>{
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,"value")!.set!.call(preference,"პაუზა შევინარჩუნოთ")
    preference.dispatchEvent(new w.Event("input",{bubbles:true}))
  })
  await click("ჩანაწერის შენახვა")
  assert.deepEqual(commands.at(-1),{action:"feedback",brand:"brand:a",id:row.id,observation:"ლურჯი ხაზი ჩანს",feedback:"პაუზა შევინარჩუნოთ",audience:""})
  row.state="unknown"
  await refresh()
  assert.equal(consent(),null)
  assert.equal(target.querySelector("video"),null)
  assert.match(target.textContent!,/სტატუსი დასაზუსტებელია/)
  await render("b")
  assert.equal(target.textContent,"")
  assert.equal(timers.size,0)
})

test("directing keeps selection order, caps at three and resets consent on each change",async t=>{
  const {view,commands,render,photo,pick,agree,consent,click,button,target}=await fixture(t)
  view.available=["a","b","c","d"]
  await render("brand:a")
  await pick(3)
  await agree()
  await pick(1)
  assert.equal(consent().checked,false)
  await pick(4)
  assert.equal(photo(2).disabled,true)
  await pick(2)
  assert.equal(photo(2).getAttribute("aria-pressed"),"false")
  assert.deepEqual([3,1,4].map(i=>photo(i).textContent),["✓ 1","✓ 2","✓ 3"])
  await agree()
  await pick(1)
  assert.equal(consent().checked,false)
  assert.equal(photo(4).textContent,"✓ 2")
  assert.equal(photo(2).disabled,false)
  await pick(2)
  assert.equal(button("სცენარის მომზადება").disabled,true)
  assert.equal(commands.length,0)
  await agree()
  await click("სცენარის მომზადება")
  assert.equal(commands.length,1)
  assert.equal(commands[0]?.action,"direct")
  assert.deepEqual(commands[0]?.photoIds,["c","d","b"])
  assert.deepEqual([...target.querySelectorAll('img[alt^="რეფერენსი"]')].map(img=>img.getAttribute("src")),
    ["c","d","b"].map(id=>"/cabinet/brand?visual=asset&id="+id))
})

test("a saved script without references cannot render until photos and fresh consent are supplied",async t=>{
  const {view,row,balance,commands,render,pick,agree,consent,click,button}=await fixture(t)
  balance.availableCredits=20
  view.available=["a","b"]
  Object.assign(row,{state:"script",direction,photoId:null,photoIds:[]})
  view.items=[row]
  await render("brand:a")
  assert.equal(consent().disabled,true)
  assert.equal(button("ვიდეოს შექმნა").disabled,true)
  await agree()
  await click("ვიდეოს შექმნა")
  assert.equal(commands.length,0)
  await pick(2)
  await agree()
  assert.equal(button("ვიდეოს შექმნა").disabled,false)
  await pick(2)
  assert.equal(consent().disabled,true)
  await pick(2)
  await agree()
  await pick(1)
  assert.equal(consent().checked,false)
  await click("ვიდეოს შექმნა")
  assert.equal(commands.length,0)
  await agree()
  await click("ვიდეოს შექმნა")
  assert.deepEqual(commands,[{action:"render",brand:"brand:a",id:row.id,photoIds:["b","a"],approve:true,credits:20}])
})

test("weekly references bind only the selected brief with ordered photos and separate credit consent",async t=>{
  const {view,target,commands,render,pick,click,button}=await fixture(t)
  view.available=["a","b","c"]
  const brief={id:"brief.1",date:"2027-02-01",title:"სათაური",concept:"ჩანაფიქრი"}
  view.weekly=[brief]
  await render("brand:a")
  const confirm="რეფერენსების დადასტურება"
  const weekly=button(confirm).closest("details")!
  await act(async()=>weekly.querySelector("summary")!.click())
  const consent=()=>weekly.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  assert.equal(consent().disabled,true)
  assert.equal(button(confirm).disabled,true)
  await pick(2,weekly)
  await act(async()=>consent().click())
  await pick(3,weekly)
  assert.equal(consent().checked,false)
  assert.equal(button(confirm).disabled,true)
  await pick(1,weekly)
  assert.equal(commands.length,0)
  await act(async()=>consent().click())
  await click(confirm)
  assert.deepEqual(commands,[{action:"references",brand:"brand:a",id:brief.id,photoIds:["b","c","a"],approve:true,credits:20}])
  assert.equal(target.contains(weekly),false)
  assert.match(target.textContent!,/რეფერენსები შენახულია/)
  assert.equal(button("სცენარის მომზადება").disabled,true)
})
