"use client"

import {useEffect,useRef,useState,type FormEvent} from "react"
import {useRouter} from "next/navigation"
import Image from "next/image"
import type {CheckedSite} from "../../lib/brand/study-preview"
import {brandWebsite} from "../../lib/brand/website"

type Mic={
  lang:string; start():void; stop():void; abort():void
  onresult:(e:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void
  onerror:()=>void; onend:()=>void
}

function domain(value:string){
  const normalized=brandWebsite(value)
  if(!normalized||/[?#]/.test(normalized))return ""
  const url=new URL(normalized), host=url.hostname
  if(url.port||host.length>241||!/[.][a-z]{2,63}$/i.test(host)||
    /(^|\.)(facebook\.com|fb\.com|fb\.me|instagram\.com|localhost|local|internal|test|invalid|example|onion|arpa)$/i.test(host))return ""
  return host
}
function VoiceInput({value,change,disabled}:{value:string;change:(v:string)=>void;disabled:(busy:boolean)=>void}){
  const [error,setError]=useState("")
  const [listening,setListening]=useState(false)
  const mic=useRef<Mic|null>(null)
  useEffect(()=>()=>{const active=mic.current;mic.current=null;active?.abort()},[])
  function listen(){
    if(mic.current){mic.current.stop();return}
    const w=window as Window&{SpeechRecognition?:new()=>Mic;webkitSpeechRecognition?:new()=>Mic}
    const Engine=w.SpeechRecognition??w.webkitSpeechRecognition
    if(!Engine){setError("ამ ბრაუზერში კარნახი მიუწვდომელია. შეგიძლია აკრიფო ან კლავიატურის მიკროფონი გამოიყენო.");return}
    function finish(){mic.current=null;setListening(false);disabled(false)}
    try{
      const active=new Engine()
      active.lang="ka-GE";mic.current=active
      active.onresult=e=>{
        if(mic.current!==active)return
        const words=Array.from(e.results,r=>r[0]?.transcript??"").join(" ").trim()
        if(words)change((value.trim()+" "+words).trim().slice(0,1400))
      }
      active.onerror=()=>{if(mic.current===active){setError("ხმის ამოცნობა ვერ მოხერხდა. შეამოწმე მიკროფონი ან აკრიფე ტექსტი.");finish()}}
      active.onend=()=>{if(mic.current===active)finish()}
      active.start();disabled(true);setListening(true);setError("")
    }catch{finish();setError("კარნახი ვერ ჩაირთო. შეგიძლია ტექსტი აკრიფო.")}
  }
  return <div className="fs-voice">
    <button type="button" className="cab-tool" aria-pressed={listening} onClick={listen}>{listening?"კარნახის შეჩერება":"ქართულად კარნახი"}</button>
    <small aria-live="polite">{error||"ხმას შენი ბრაუზერი ამოიცნობს. UNDA მხოლოდ დადასტურებულ ტექსტს მიიღებს."}</small>
  </div>
}

const busyMessage="ვამზადებთ კვლევას, სტრატეგიას და პირველი კვირის გეგმას…"
const stages:Record<string,string>={
  discovery:"ვსწავლობთ ბრენდს, შეთავაზებებს და მყიდველის არჩევანს…",
  "discovery-sources":"ვაგროვებთ ინფორმაციას შენს ბრენდზე…",
  "discovery-understanding":"ვსწავლობთ, რას სთავაზობ მომხმარებელს და რა გამოარჩევს შენს ბრენდს…",
  "discovery-audiences":"ვარკვევთ, ვის და როდის შეიძლება დასჭირდეს შენი შეთავაზება…",
  buyer:"ვსწავლობთ, რას ადარებს მყიდველი და რა უშლის ხელს გადაწყვეტილების მიღებაში…",
  "discovery-profiles":"ვარჩევთ, როგორ მივმართოთ აუდიტორიის სხვადასხვა ჯგუფს…",
  "discovery-envelope":"ვაზუსტებთ ბრენდის საუბრის ტონს და სტილს…",
  "discovery-ready":"ბრენდის კვლევა დასრულდა. გადავდივართ სტრატეგიაზე…",
  strategy:"ვარჩევთ აუდიტორიას და ვამზადებთ სტრატეგიას…",
  planning:"ვადგენთ პირველი კვირის მიზანს და მოქმედების გეგმას…",
  creative:"ვამუშავებთ იდეებს და ვარჩევთ პირველი კვირის თემებს…",
  channels:"ვარჩევთ სოციალურ ქსელებს და გამოქვეყნების სიხშირეს…",
  situations:"ვეძებთ ყოველდღიურ სიტუაციებს, რომლებშიც შენი შეთავაზება ადამიანს გამოადგება…",
  observations:"ვარკვევთ, რა არის ადამიანისთვის მნიშვნელოვანი თითოეულ სიტუაციაში…",
  ideas:"თითოეული სიტუაციისთვის პოსტების იდეებს ვამუშავებთ…",
  assessment:"ვაფასებთ, რომელი იდეა გააჩენს ინტერესს და რომელი დაეხმარება მყიდველს არჩევანში…",
  commercial:"ვადარებთ იდეებს შენი ბიზნესის მიზნების მიხედვით…",
  selection:"ვარჩევთ ყველაზე საინტერესო იდეებს პირველი კვირისთვის…",
  editor:"ვამოწმებთ შერჩეულ იდეებს და ვაზუსტებთ, რა დაგვჭირდება მათ განსახორციელებლად…",
  schedule:"შერჩეულ თემებს კვირის დღეებსა და სოციალურ ქსელებზე ვანაწილებთ…",
  "schedule-review":"ვადარებთ კვირის გეგმას შერჩეულ იდეებს…",
  report:"ვამზადებთ კვლევის საბოლოო ანგარიშს…"
}
const counts:Record<string,string>={
  observations:"განხილული სიტუაციები",ideas:"სიტუაციები, რომლებისთვისაც იდეები უკვე გვაქვს",
  assessment:"შეფასებული იდეები",editor:"შემოწმებული იდეები"
}
export function Waiting({stage}:{stage?:string|undefined}={}){
  const router=useRouter()
  const [key="",count]=(stage??"").split("/")
  useEffect(()=>{const timer=setInterval(()=>router.refresh(),4000);return ()=>clearInterval(timer)},[router])
  return <div className="cab-panel" role="status"><progress aria-label="კვლევა მიმდინარეობს"/><p>{stages[key]??busyMessage}</p>
    {count&&/^[1-9]\d*$/.test(count)&&counts[key]&&<p>{counts[key]} · {count}</p>}
    <p>შეგიძლია მოგვიანებითაც დაბრუნდე. შედეგი ამ ანგარიშზე შეინახება.</p></div>
}
function PreviewCard({info}:{info:CheckedSite}){
  return <section className="fs-check" aria-label="ვებსაიტის წინასწარი ხედი">
    <div className="fs-check-head">
      {info.icon&&<Image unoptimized src={info.icon} alt="" width={32} height={32}/>}
      <bdi dir="ltr">{new URL(info.url).hostname}</bdi>
      <span>საიტის წინასწარი ხედი</span>
    </div>
    <div className="fs-check-main">
      <div><h3>{info.title}</h3>
        {info.heading&&info.heading!==info.title&&<p>{info.heading}</p>}
        {info.description&&<p>{info.description}</p>}
      </div>
      {info.image&&<Image unoptimized src={info.image} alt="გამოსახულება საიტის მთავარი გვერდიდან" width={240} height={165}/>}
    </div>
  </section>
}

export function StudyForm({website}:{website:string}){
  const [site,setSite]=useState(website),[name,setName]=useState(""),[notes,setNotes]=useState("")
  const [topic,setTopic]=useState(""),[voice,setVoice]=useState("")
  const [review,setReview]=useState(!!website&&!!domain(website))
  const [error,setError]=useState(""),[speaking,setSpeaking]=useState(false),[busy,setBusy]=useState(false)
  const top=useRef<HTMLHeadingElement>(null)
  const websiteHost=domain(site)
  const label=name.trim()||websiteHost.replace(/^www\./,"").slice(0,100)
  const [preview,setPreview]=useState<CheckedSite|null>(null)
  const [ack,setAck]=useState(false)
  const [attempt,setAttempt]=useState(0)
  const checked=!websiteHost||!!(preview&&(!preview.warning||ack))
  useEffect(()=>{
    if(!review||!websiteHost)return
    const controller=new AbortController()
    let active=true
    const expired=setTimeout(()=>{
      setPreview(null);setAck(false)
      setError("წინასწარი შემოწმების ვადა გავიდა. გადაამოწმე ინფორმაცია ხელახლა.")
    },14*60_000)
    const timeout=setTimeout(()=>controller.abort(),22_000)
    const start=setTimeout(async()=>{
      try{
        const response=await fetch("/research/action",{method:"POST",redirect:"error",cache:"no-store",
          body:new URLSearchParams({action:"preview",website:websiteHost,name:label,notes,topic,voice}),signal:controller.signal})
        const result=await response.json()
        if(!active)return
        if(response.ok&&result.token)setPreview(result)
        else setError(result.message||"საიტის შემოწმება ვერ მოხერხდა. სცადე ხელახლა.")
      }catch{
        if(active)setError("ვებსაიტი ვერ შევამოწმეთ. გადაამოწმე მისამართი და სცადე ხელახლა. უფასო კვლევა არ დაგიხარჯავს.")
      }finally{clearTimeout(timeout)}
    },0)
    return ()=>{active=false;controller.abort();clearTimeout(start);clearTimeout(timeout);clearTimeout(expired)}
  },[review,websiteHost,label,notes,topic,voice,attempt])

  function advance(event:FormEvent<HTMLFormElement>){
    if(busy||speaking||(review&&!checked)){event.preventDefault();return}
    if(review){setBusy(true);return}
    event.preventDefault()
    if(site.trim()&&!websiteHost){setError("შეიყვანე ბიზნესის საჯარო ვებსაიტის მისამართი, მაგალითად unda.pro. სოციალური ქსელის გვერდს ვერ გამოვიყენებთ.");return}
    if(!websiteHost&&(!name.trim()||notes.trim().length<12)){setError("ვებსაიტის გარეშე მიუთითე ბრენდის სახელი და მოკლედ აღწერე, რას აკეთებს შენი ბიზნესი.");return}
    if(topic.trim()&&topic.trim().length<3){setError("თემისთვის სულ მცირე სამი სიმბოლოა საჭირო.");return}
    setError("");setReview(true);requestAnimationFrame(()=>top.current?.focus())
  }
  return <form className="cab-panel cab-editor fs-form" method="post" action="/research/action" onSubmit={advance}>
    <h2 tabIndex={-1} ref={top}>{review?"ამ ბიზნესის კვლევას ვიწყებთ?":"რომელი ბიზნესი შევისწავლოთ?"}</h2>
    {review?<><input type="hidden" name="action" value="start"/><input type="hidden" name="confirm" value="yes"/>
      <input type="hidden" name="website" value={websiteHost}/><input type="hidden" name="name" value={label}/>
      <input type="hidden" name="notes" value={notes}/><input type="hidden" name="topic" value={topic}/>
      <input type="hidden" name="voice" value={voice}/>
      {websiteHost&&<>{preview?<><PreviewCard info={preview}/>
        <input type="hidden" name="preview" value={preview.token}/>
        {preview.warning&&<div className="fs-check-alert cab-alert">
          <p role="alert">{preview.warning}</p>
          <label><input required type="checkbox" name="websiteVerified" value="yes" checked={ack} onChange={e=>setAck(e.target.checked)}/>
            <span>ვადასტურებ, რომ <bdi dir="ltr">{websiteHost}</bdi> სწორი მისამართია.</span></label>
        </div>}
      </>:error?<div className="cab-alert"><p role="alert">{error}</p>
        <button type="button" className="cab-tool" onClick={()=>{setError("");setAttempt(n=>n+1)}}>ხელახლა შემოწმება</button>
      </div>:<p role="status">ვკითხულობთ საიტის მთავარ გვერდს…</p>}</>}
      <div className="fs-review"><strong>{label}</strong>
        {websiteHost&&<p>{'https://'+websiteHost}</p>}{notes&&<p>{notes}</p>}
        {topic&&<p>პირველი თემა · {topic}</p>}{voice&&<p>{voice==="formal"?"თქვენობით":"შენობით"}</p>}</div>
      <p>უფასო ტარიფი ერთ ბრენდს მოიცავს. დადასტურების შემდეგ ამ ტარიფზე ბრენდსა და ვებსაიტს ვეღარ შეცვლი. კვლევის შედეგი, სტრატეგია და ერთი კვირის გეგმა შენს კაბინეტში დარჩება.</p>
      <div className="cab-actions"><button type="submit" className="cab-button" disabled={busy||!checked}>კვლევის დაწყება →</button>
        <button type="button" className="cab-tool" disabled={busy} onClick={()=>{setPreview(null);setError("");setAck(false);setReview(false);requestAnimationFrame(()=>top.current?.focus())}}>ინფორმაციის შესწორება</button></div>
      {busy&&<p role="status">{busyMessage}</p>}
    </>:<>
      <p>შეიყვანე ვებსაიტი ან მოგვიყევი შენი ბიზნესის შესახებ. შეგიძლია ორივე წყაროც გამოიყენო.</p>
      <label>ვებსაიტი · სურვილისამებრ<input inputMode="url" autoCapitalize="none" spellCheck={false} value={site} placeholder="მაგ. unda.pro" maxLength={250} onChange={e=>setSite(e.target.value)}/></label>
      <label>ბრენდის სახელი{site.trim()?" · სურვილისამებრ":""}<input value={name} maxLength={100} required={!site.trim()} onChange={e=>setName(e.target.value)}/></label>
      <label>რას აკეთებ და ვისთვის?{site.trim()?" · სურვილისამებრ":""}<textarea value={notes} onChange={e=>setNotes(e.target.value)} readOnly={speaking} rows={4} maxLength={1400} placeholder="აღწერე შენი საქმიანობა ორი-სამი წინადადებით" required={!site.trim()}/></label>
      <VoiceInput value={notes} change={setNotes} disabled={setSpeaking}/>
      <details className="fs-options" open={!!topic||!!voice||undefined}><summary>თემა და საუბრის ტონი · სურვილისამებრ</summary>
        <label>რას გეკითხებიან ყველაზე ხშირად?<input value={topic} onChange={e=>setTopic(e.target.value)} maxLength={180}/></label>
        <label>როგორ მივმართოთ მკითხველს?<select value={voice} onChange={e=>setVoice(e.target.value)}>
          <option value="">ჯერ არ გადამიწყვეტია</option><option value="formal">თქვენობით</option><option value="informal">შენობით</option></select></label></details>
      {error&&<p className="cab-alert" role="alert">{error}</p>}
      <button type="submit" className="cab-button" disabled={speaking}>ინფორმაციის გადამოწმება →</button>
    </>}
  </form>
}

export function Retry({supplement}:{supplement:boolean}){
  const [busy,setBusy]=useState(false)
  return <form className="cab-editor" action="/research/action" method="post" onSubmit={()=>setBusy(true)}>
    <input type="hidden" name="action" value="retry"/><input type="hidden" name="confirm" value="yes"/>
    {supplement&&<label>თუ საიტი არ იხსნება, ამავე ბრენდის აღწერაც საკმარისია<textarea name="notes" minLength={12} maxLength={1400} rows={3}/></label>}
    <button className="cab-button" disabled={busy}>{busy?"ვცდილობთ ხელახლა…":"კვლევის გაგრძელება →"}</button>
  </form>
}

export function PrintReport({compact=false}:{compact?:boolean}={}){
  const ref=useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    const report=ref.current?.closest(".fs-report")
    if(!report)return
    const closed=new Set<HTMLDetailsElement>()
    function expand(){
      report?.querySelectorAll<HTMLDetailsElement>("details:not([open])").forEach(el=>{
        closed.add(el)
        el.open=true
      })
    }
    function restore(){
      closed.forEach(el=>{el.open=false})
      closed.clear()
    }
    window.addEventListener("beforeprint",expand)
    window.addEventListener("afterprint",restore)
    return ()=>{
      window.removeEventListener("beforeprint",expand)
      window.removeEventListener("afterprint",restore)
      restore()
    }
  },[])
  if(compact)return <button ref={ref} type="button" onClick={()=>window.print()}
    aria-label="ბეჭდვა ან PDF-ად შენახვა" title="ბეჭდვა ან PDF-ად შენახვა">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8V3h12v5M6 17H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6zM18 11h.1"/>
    </svg>PDF
  </button>
  return <button ref={ref} type="button" className="cab-tool fs-no-print" onClick={()=>window.print()}>ბეჭდვა ან PDF-ად შენახვა</button>
}

export function Invite(){
  const [message,setMessage]=useState(""),[fallback,setFallback]=useState("")
  const [busy,setBusy]=useState(false)
  function count(kind:string){
    void fetch("/research/action",{method:"POST",body:new URLSearchParams({action:"invite",kind}),keepalive:true}).catch(()=>{})
  }
  async function send(){
    if(busy)return
    setBusy(true);setMessage("");setFallback("")
    const url=new URL("/research/action?via=friend",window.location.origin).href
    count("click")
    try{
      if(typeof navigator.share==="function"){
        await navigator.share({title:"UNDA",text:"შეისწავლე შენი ბრენდი უფასოდ",url})
        count("share");setMessage("გაზიარების ფანჯარა დაიხურა.")
      }else{
        await navigator.clipboard.writeText(url)
        count("copy");setMessage("ბმული დაკოპირდა.")
      }
    }catch(e){
      if(!(e instanceof Error&&e.name==="AbortError")){setMessage("დააკოპირე ეს ბმული");setFallback(url)}
    }finally{setBusy(false)}
  }
  return <div className="fs-invite fs-no-print">
    <button type="button" disabled={busy} className="cab-tool" onClick={send}>გაუზიარე მეგობარს</button>
    <small>გააზიარებ მხოლოდ UNDA-ს ბმულს. შენი კვლევა პირად კაბინეტში რჩება.</small>
    <span role="status">{message}</span>
    {fallback&&<input readOnly value={fallback} aria-label="UNDA-ს ბმული" onFocus={e=>e.target.select()}/>}
  </div>
}
