"use client"

import {useEffect,useId,useRef,useState,type ReactNode} from "react"
import {displayDate} from "../../application/dashboard/model"
import type {ConversationEntry,Discussion,Discuss} from "../../lib/brand/discussion"
import {Icon} from "../workspace/icons"

type Speech={
  lang:string;continuous:boolean;interimResults:boolean
  start:()=>void;stop:()=>void;abort:()=>void
  onend:()=>void;onerror:(e:{error:string})=>void
  onresult:(e:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void
}
function speechEngine(){
  const w=window as Window&{SpeechRecognition?:new()=>Speech;webkitSpeechRecognition?:new()=>Speech}
  return w.SpeechRecognition??w.webkitSpeechRecognition
}
type Screen={discussion?:Discussion;version:string}
type Props<T extends Screen>={
  brandId:string;screen:T;subject:string;week?:string;target?:string;onUpdate:(value:T,latest?:ConversationEntry)=>void
  locked:boolean;lock:(busy:boolean)=>void;children?:ReactNode;primary?:ReactNode;acceptWeek?:boolean;accepted?:boolean
}
function bubble(){
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-8l-5 4zM7 8h10M7 13h6"/></svg>
}
function Entry({row}:{row:ConversationEntry}){
  return <article className="dc-entry">
    <small>{displayDate(row.date,{year:"numeric",hour:"2-digit"})} · {row.subject}</small>
    <div className="dc-said">{row.text}</div>
    <div className="dc-reply"><strong>UNDA</strong><p>{row.reply}</p></div>
  </article>
}
export function ConversationHistory({data}:{data:Discussion|undefined}){
  if(!data?.entries.length)return null
  return <details className="dc-history"><summary>საუბრის ისტორია</summary>
    {data.entries.map(row=><Entry key={row.id} row={row}/>)}
  </details>
}

export function DiscussionPanel<T extends Screen>({brandId,screen,week,target="main",subject,onUpdate,lock,locked,acceptWeek,accepted,children,primary}:Props<T>){
  const [open,setOpen]=useState(false),[draft,setDraft]=useState(""),[error,setError]=useState("")
  const [busy,setBusy]=useState(false),[listening,setListening]=useState(false),[dictated,setDictated]=useState(false)
  const [stale,setStale]=useState(false)
  const input=useRef<HTMLTextAreaElement>(null),mic=useRef<Speech|null>(null)
  const id=useId()
  const attempt=useRef<{signature:string;key:string}|null>(null)
  const entries=screen.discussion?.entries.filter(t=>t.target===target)??[]
  const latest=entries[0]
  const section=week?"weekly":"strategy"
  useEffect(()=>()=>{
    const session=mic.current
    mic.current=null
    session?.abort()
  },[])
  useEffect(()=>{if(open)input.current?.focus()},[open])
  function dictate(){
    if(mic.current){mic.current.stop();return}
    const Engine=speechEngine()
    if(!Engine){setError("ამ ბრაუზერში კარნახი მიუწვდომელია. შეგიძლია გამოიყენო კლავიატურის მიკროფონი ან აკრიფო ტექსტი.");input.current?.focus();return}
    setError("")
    try{
      const session=new Engine()
      mic.current=session
      session.lang="ka-GE";session.interimResults=false;session.continuous=false
      session.onresult=e=>{
        if(mic.current!==session)return
        const words=Array.from(e.results,r=>r[0]?.transcript??"").join(" ").trim()
        if(words){setDraft(old=>[old.trim(),words].filter(Boolean).join(" "));setDictated(true)}
      }
      session.onerror=e=>{
        if(mic.current!==session)return
        setError(e.error==="not-allowed"?"მიკროფონზე წვდომა არ გვაქვს. შეგიძლია დაწერო.":"ხმის ამოცნობა ვერ მოხერხდა. სცადე ხელახლა ან აკრიფე ტექსტი.")
        setListening(false);mic.current=null
      }
      session.onend=()=>{if(mic.current===session){mic.current=null;setListening(false);input.current?.focus()}}
      session.start();setListening(true)
    }catch{mic.current=null;setListening(false);setError("ხმის ამოცნობა ვერ ჩაირთო. შეგიძლია აკრიფო ტექსტი.")}
  }
  async function send(command:Discuss["input"]){
    if(busy||locked||listening)return
    const signature=JSON.stringify([screen.version,target,command])
    if(attempt.current?.signature!==signature)attempt.current={signature,key:crypto.randomUUID()}
    const key=attempt.current.key
    setBusy(true);lock(true);setError("");setStale(false)
    try{
      const form=new FormData()
      const fields={id:brandId,action:section+".discuss",version:screen.version,key,target,week:week??"",...command}
      for(const [k,v] of Object.entries(fields))form.set(k,String(v))
      const request=()=>fetch("/cabinet/brand",{method:"POST",body:form,cache:"no-store"})
      const response=await request()
      if(response.status===409){
        form.set("action",section+".read")
        const fresh=await request()
        if(!fresh.ok)throw Error("refresh")
        const updated=await fresh.json() as T
        setStale(true);attempt.current=null
        onUpdate(updated)
        return
      }
      if(!response.ok)throw Error(String(response.status))
      const fresh=await response.json() as T
      const entry=fresh.discussion?.entries.find(r=>r.id===key)
      if(!entry)throw Error("missing")
      if(command.kind==="message"){setDraft("");setDictated(false)}
      attempt.current=null
      if(command.kind!=="acceptWeek")setOpen(true)
      onUpdate(fresh,entry)
    }catch(err){
      const code=err instanceof Error?err.message:""
      setError(code==="403"||code==="401"?"წვდომა ვერ დადასტურდა. შეამოწმე ანგარიში და გამოწერა.":
        code==="400"?"გადაამოწმე შეტყობინება. მაქსიმალური სიგრძეა 1200 სიმბოლო.":"პასუხი ვერ მივიღეთ. იგივე მოქმედება შეგიძლია უსაფრთხოდ გაიმეორო.")
    }finally{setBusy(false);lock(false)}
  }
  const blocked=busy||locked||listening
  return <div className="dc">
    <div className="dc-actions">
      {primary}
      {accepted?<span className="dc-ok"><Icon name="check"/>გეგმა დამტკიცებულია</span>:acceptWeek&&
        <button type="button" className="cab-button" disabled={blocked} onClick={()=>void send({kind:"acceptWeek"})}>ვეთანხმები <Icon name="check"/></button>}
      <button className="dc-open" type="button" disabled={blocked} aria-expanded={open} aria-controls={id}
        onClick={()=>{setOpen(!open);setError("")}}>{bubble()}{open?"დახურვა":"მაქვს შენიშვნა"}</button>
      {children}
    </div>
    {open&&<div id={id} className="dc-panel">
      <div className="dc-head"><strong>{subject}</strong></div>
      {entries.length>1&&<details><summary>წინა შეტყობინებები · {entries.length-1}</summary>{entries.slice(1).reverse().map(r=><Entry row={r} key={r.id}/>)}</details>}
      <div aria-live="polite">{latest&&<Entry row={latest}/>}</div>
      {latest&&latest.options.length>0&&(latest.version===screen.version?
        <div className="dc-actions">{latest.options.map((option,index)=><button type="button" className="dc-option" key={index}
          disabled={blocked} onClick={()=>void send({kind:"select",parent:latest.id,index})}>{option}</button>)}</div>:
        <small>ეს პასუხი წინა ვერსიას ეხება. თუ ცვლილება ისევ გსურს, მოგვწერე ახლანდელ გეგმაზე.</small>)}
      <form onSubmit={e=>{e.preventDefault();if(draft.trim()&&draft.length<=1200)void send({kind:"message",text:draft.trim()})}}>
        <label htmlFor={id+"-input"}>{latest?"საუბრის გაგრძელება":"რას ფიქრობ?"}</label>
        <textarea id={id+"-input"} ref={input} maxLength={1200} rows={3} value={draft} disabled={blocked}
          placeholder={target!=="main"?"მაგალითად, პარასკევს ხომ არ ჯობია?":week?"შეგიძლია გვკითხო ან გვითხრა, რას შეცვლიდი.":"რომელი ნაწილი გაინტერესებს ან არ მოგწონს?"}
          onChange={e=>{setDraft(e.target.value);setError("")}}/>
        <div className="dc-actions">
          <button type="button" className="dc-voice" aria-pressed={listening} disabled={busy||locked} onClick={dictate}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></svg>
            {listening?"დასრულება":"ხმით თქმა"}
          </button>
          <button type="submit" className="cab-button" disabled={blocked||!draft.trim()||draft.length>1200}>გაზიარება <Icon name="arrow"/></button>
        </div>
        <small>{draft.length>1200?"შეამოკლე ტექსტი 1200 სიმბოლომდე.":listening?"გისმენთ…":dictated?"გადაამოწმე ამოცნობილი ტექსტი გაზიარებამდე.":"ხმას ბრაუზერის სერვისი ამუშავებს. UNDA ტექსტს მხოლოდ გაზიარებისას მიიღებს."}</small>
      </form>
    </div>}
    {busy&&<small role="status">ვამოწმებთ…</small>}
    {stale&&<p role="alert">გაჩვენებთ განახლებულ ვერსიას. ისევ გსურს ცვლილება? გადაამოწმე და ხელახლა დაადასტურე.</p>}
    {error&&<p role="alert">{error}</p>}
  </div>
}
