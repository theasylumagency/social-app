"use client"

import {useEffect,useRef,useState,type FormEvent} from "react"
import {useRouter} from "next/navigation"
import Image from "next/image"
import type {CheckedSite,StudyIntake} from "../../lib/brand/study-preview"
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
    /(^|\.)(facebook\.com|fb\.com|fb\.me|instagram\.com|linkedin\.com|tiktok\.com|x\.com|twitter\.com|youtube\.com|localhost|local|internal|test|invalid|example|onion|arpa)$/i.test(host))return ""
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
        if(!words)return
        const text=(value.trim()+" "+words).trim()
        if(text.length>900)setError("აღწერაში პირველი 900 სიმბოლო ჩაეტია. გაგრძელებამდე გადაამოწმე ტექსტი.")
        change(text.slice(0,900).replace(/[\uD800-\uDBFF]$/u,""))
      }
      active.onerror=()=>{if(mic.current===active){setError("ხმის ამოცნობა ვერ მოხერხდა. შეამოწმე მიკროფონი ან აკრიფე ტექსტი.");finish()}}
      active.onend=()=>{if(mic.current===active)finish()}
      active.start();disabled(true);setListening(true);setError("")
    }catch{finish();setError("კარნახი ვერ ჩაირთო. შეგიძლია ტექსტი აკრიფო.")}
  }
  return <div className="fs-voice">
    <button type="button" className="cab-tool" aria-pressed={listening} onClick={listen}>{listening?"კარნახის შეჩერება":"ქართულად კარნახი"}</button>
    <small aria-live="polite">{error||"ხმას შენი ბრაუზერი ამოიცნობს. გაგრძელებამდე შეგიძლია ტექსტი შეასწორო."}</small>
  </div>
}

const busyMessage="ვსწავლობთ ბრენდს და ვამზადებთ შენს შეფასებას…"
const stages:Record<string,string>={
  presentation:"სტრატეგიული დირექტორი კვლევის შედეგებს წარსადგენად ამზადებს…",
  discovery:"ვსწავლობთ ბრენდს, შეთავაზებებს და მყიდველის არჩევანს…",
  "discovery-sources":"ვაგროვებთ ინფორმაციას შენს ბრენდზე…",
  "discovery-understanding":"ვსწავლობთ, რას სთავაზობ მომხმარებელს და რა გამოარჩევს შენს ბრენდს…",
  "discovery-audiences":"ვარკვევთ, ვის და როდის შეიძლება დასჭირდეს შენი შეთავაზება…",
  buyer:"ვსწავლობთ, რას ადარებს მყიდველი და რა უშლის ხელს გადაწყვეტილების მიღებაში…",
  "discovery-profiles":"ვარჩევთ, როგორ მივმართოთ აუდიტორიის სხვადასხვა ჯგუფს…",
  "discovery-envelope":"ვაზუსტებთ ბრენდის საუბრის ტონს და სტილს…",
  "discovery-ready":"ბრენდის შესახებ ინფორმაციას ვაჯამებთ…",
  market:"ვეძებთ კონკურენტებს და ვადარებთ მათ ფასებსა და შეთავაზებებს…",
  post:"ვიგონებთ ამბავს და ვწერთ მზა პოსტს…",
  polish:"რედაქტორი ტექსტებს ამოწმებს და ხვეწს…",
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

type Source = "website" | "manual" | "unavailable"
type IntakeRequest = {submitted?:boolean; website:string;name:string;notes:string;source:Source}
type Facts = Pick<StudyIntake,"name"|"offer"|"audience">
type AnswerId = StudyIntake["questions"][number]["id"]
const answerLabels:Record<AnswerId,string>={
  offer:"შეთავაზება",audience:"მომხმარებელი",priority:"პრიორიტეტი",market:"ბაზარი"
}

class IntakeError extends Error {
  constructor(message:string,readonly issue:string,readonly status:number){super(message)}
}

// The server can redirect a stale session or a previously started study. Never
// follow URLs copied from website content or an external source.
async function send<T>(data:Record<string,string>,controller:AbortController):Promise<T|null>{
  const timeout=setTimeout(()=>controller.abort(),35_000)
  try{
    const response=await fetch("/research/action",{method:"POST",redirect:"error",cache:"no-store",
      headers:{Accept:"application/json"},body:new URLSearchParams(data),signal:controller.signal})
    const result=await response.json()
    controller.signal.throwIfAborted()
    const redirect=result.redirect??(response.ok&&result.started&&data.action==="start"?
      "/cabinet?tab=overview"+(data.noSite==="yes"?"&from=no-site":""):null)
    if(typeof redirect==="string"){
      const target=new URL(redirect,window.location.origin)
      if(target.origin!==window.location.origin||!["/cabinet","/research","/login","/register"].includes(target.pathname))
        throw Error("invalid return path")
      window.location.assign(target.href)
      return null
    }
    if(!response.ok||result.issue)throw new IntakeError(result.message||"გადაამოწმე ინფორმაცია და სცადე ხელახლა.",result.issue,response.status)
    return result
  }finally{clearTimeout(timeout)}
}

export function StudyForm({website}:{website:string}){
  const [source,setSource]=useState<Source>("website")
  const [site,setSite]=useState(website)
  const [name,setName]=useState("")
  const [notes,setNotes]=useState("")
  const [speaking,setSpeaking]=useState(false)
  const [error,setError]=useState("")
  const [unavailable,setUnavailable]=useState(false)
  const [request,setRequest]=useState<IntakeRequest|null>(()=>domain(website)?
    {source:"website",website:domain(website),name:"",notes:""}:null)
  const [review,setReview]=useState<{input:IntakeRequest;info:StudyIntake}|null>(null)
  const heading=useRef<HTMLHeadingElement>(null)
  const online=source==="website",busy=!!request
  const host=domain(site)

  // A carried domain goes directly to intake. The cancellable task also keeps
  // Strict Mode's mount replay and late responses from duplicating the request.
  useEffect(()=>{
    if(!request)return
    const controller=new AbortController()
    let active=true
    const timer=setTimeout(async()=>{
      try{
        const fields=request.website?{website:request.website}:{name:request.name,notes:request.notes}
        const info=await send<StudyIntake>({action:"intake",...fields},controller)
        if(!active||!info)return
        if(!info.name||!Array.isArray(info.questions)||request.website&&!info.token)throw Error("incomplete intake")
        // Only an explicit submission can reserve the free study. Links with
        // a prefilled domain can inspect it, but must never consume it on GET.
        if(request.submitted&&!info.warning&&!info.questions.some(q=>q.required)){
          const result=await send<{started:boolean}>({
            action:"start",confirm:"yes",website:request.website,name:request.website?info.name:request.name,
            notes:request.notes,...(request.website?{preview:info.token}:request.source==="manual"?{noSite:"yes"}:{})
          },controller)
          if(result!==null)throw Error("unknown start status")
          return
        }
        setReview({input:request,info})
        setRequest(null)
      }catch(cause){
        if(!active)return
        const failedSite=!!request.website&&(cause instanceof IntakeError?cause.status===422:controller.signal.aborted)
        setUnavailable(failedSite)
        setError(failedSite?"ვებსაიტის წაკითხვა ვერ მოვახერხეთ. გადაამოწმე მისამართი ან კვლევა მოკლე აღწერით გააგრძელე. უფასო კვლევა არ დაგიხარჯავს.":
          cause instanceof IntakeError?cause.message:"ინფორმაციის შემოწმება ვერ მოხერხდა. ჩანაწერი შენარჩუნებულია. სცადე ხელახლა.")
        setRequest(null)
      }
    },0)
    return ()=>{active=false;clearTimeout(timer);controller.abort()}
  },[request])

  function change(next:Source){
    setReview(null);setError("");setRequest(null);setUnavailable(false);setSource(next)
    requestAnimationFrame(()=>heading.current?.focus())
  }
  function check(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(busy||speaking)return
    if(online&&!host){
      setError("ჩაწერე ბიზნესის ვებსაიტის მისამართი, მაგალითად unda.pro. სოციალური გვერდის ბმული ვერ გამოგვადგება.")
      return
    }
    if(!online&&(!name.trim()||notes.trim().length<12)){
      setError("მიუთითე ბრენდის სახელი და აღწერე საქმიანობა სულ მცირე 12 სიმბოლოთი.")
      return
    }
    setError("");setUnavailable(false)
    setRequest({source,submitted:true,website:online?host:"",name:online?"":name.trim(),notes:online?"":notes.trim()})
  }
  if(review)return <StudyReview {...review} back={()=>change(source)}/>

  return <form method="post" action="/research/action" className="cab-panel cab-editor fs-form fs-intake" onSubmit={check}>
    <div className="fs-intro">
      <span className="cab-tag">ბრენდის უფასო კვლევა</span>
      <h1 ref={heading} tabIndex={-1}>{busy?"ვეცნობით შენს ბრენდს":online?"რომელი ვებსაიტი შევისწავლოთ?":"მოკლედ მოგვიყევი შენს საქმეზე"}</h1>
      <p>{online?"საიტიდან გავიგებთ, რას სთავაზობ მომხმარებელს. თუ რამე დაგვაკლდება, თავად გკითხავთ.":
        "ორი-სამი წინადადებაც საკმარისია. შეგიძლია აკრიფო ან გვიკარნახო."}</p>
    </div>
    {online?<label>ბრენდის ვებსაიტი
      <input name="website" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false}
        required readOnly={busy} value={site} placeholder="მაგ. unda.pro" maxLength={250}
        onChange={e=>{setSite(e.target.value);setError("");setUnavailable(false)}}/>
    </label>:<>
      {source==="unavailable"&&<p className="cab-help">კვლევას შენი აღწერით ჩავატარებთ. ვებსაიტი <bdi dir="ltr">{host}</bdi> კვლევაში არ შევა.</p>}
      <label>რა ჰქვია შენს ბრენდს?
        <input name="name" required readOnly={busy} value={name} maxLength={100} onChange={e=>setName(e.target.value)}/>
      </label>
      <label>რას აკეთებ?
        <textarea name="notes" required readOnly={busy||speaking} value={notes} rows={4} maxLength={900}
          placeholder="მაგ. მცხეთაში კერამიკის სახელოსნო გვაქვს. ჭურჭელს ვამზადებთ და მასტერკლასებს ვატარებთ."
          onChange={e=>setNotes(e.target.value)}/>
      </label>
      {!busy&&<VoiceInput value={notes} change={setNotes} disabled={setSpeaking}/>}
    </>}
    {error&&<p className="cab-alert" role="alert">{error}</p>}
    <div className="cab-actions">
      {busy?<p role="status">{online?"ვკითხულობთ ვებსაიტს…":"ვეცნობით შენს საქმიანობას…"}</p>:
        <button type="submit" className="cab-button" disabled={speaking}>
          {unavailable?"ხელახლა ცდა":"დაიწყე ბრენდის კვლევა →"}
        </button>}
      {busy?<button type="button" className="cab-tool" onClick={()=>change(source)}>შესწორება</button>:
        <button type="button" className="cab-tool" disabled={speaking}
          onClick={()=>change(online?(unavailable?"unavailable":"manual"):"website")}>
          {online?(unavailable?"აღწერით გაგრძელება":"ვებსაიტი არ მაქვს"):"ვებსაიტის მითითება"}
        </button>}
    </div>
    <p className="cab-help">უფასოდ მიიღებ ერთი ბრენდის შეფასებას. შევისწავლით შენს შეთავაზებას, მყიდველის არჩევანს და ხელმისაწვდომ ალტერნატივებს. ბარათი არ გჭირდება.</p>
  </form>
}

function StudyReview({input,info,back}:{input:IntakeRequest;info:StudyIntake;back:()=>void}){
  const [facts,setFacts]=useState<Facts>({name:info.name,offer:info.offer,audience:info.audience})
  const [editing,setEditing]=useState(false)
  const [answers,setAnswers]=useState<Partial<Record<AnswerId,string>>>({})
  const [comparisons,setComparisons]=useState("")
  const [siteCard,setSiteCard]=useState<CheckedSite>(info)
  const [signed,setSigned]=useState({token:info.token,warning:info.warning,name:info.name,notes:"",ownerComparisons:""})
  const [ack,setAck]=useState(false)
  const [error,setError]=useState("")
  const [busy,setBusy]=useState(false)
  const active=useRef<AbortController|null>(null)
  const heading=useRef<HTMLHeadingElement>(null)
  const {website}=input
  const name=website?facts.name.trim():input.name
  useEffect(()=>{
    heading.current?.focus()
    return ()=>active.current?.abort()
  },[])

  // Keep inferred site copy out of founder notes. Only explicitly supplied or
  // corrected facts are passed on as the customer's description.
  const lines=[input.notes]
  if(website){
    for(const key of ["offer","audience"] as const){
      const value=facts[key].trim()
      if(value!==info[key].trim()&&value)lines.push(answerLabels[key]+" — "+value)
    }
  }
  for(const q of info.questions){
    const value=answers[q.id]?.trim()
    if(value)lines.push(answerLabels[q.id]+" — "+value)
  }
  const notes=lines.filter(Boolean).join("\n")
  const missing=info.questions.some(q=>q.required&&!answers[q.id]?.trim())
  // Surface the required domain check as soon as the name changes, before
  // the user presses Start. The server still signs and enforces that check.
  const warning=!website?"":name===signed.name?signed.warning:name===info.name?info.warning:
    "ბრენდის სახელი შეცვალე. გადაამოწმე, რომ ვებსაიტი ამ ბრენდს ეკუთვნის."
  const ready=!!name&&!missing&&(!warning||ack)
  const submit=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault()
    if(active.current)return
    if(editing){
      if(!name)return
      setEditing(false);setError("");heading.current?.focus()
      return
    }
    if(!ready)return
    const controller=new AbortController()
    active.current=controller
    setBusy(true);setError("")
    const ownerComparisons=comparisons.trim()
    const fields={website,name,notes,...(ownerComparisons?{ownerComparisons}:{})}
    let leaving=false
    try{
      let token=signed.token
      if(website&&(name!==signed.name||notes!==signed.notes||ownerComparisons!==signed.ownerComparisons)){
        const checked=await send<CheckedSite>({action:"preview",...fields,intakeToken:info.token,intakeName:info.name},controller)
        if(!checked)return
        if(!checked.token)throw Error("missing preview")
        token=checked.token
        setSigned({name,notes,ownerComparisons,token,warning:checked.warning})
        if(checked.warning&&!ack)return
      }
      const result=await send<{started:boolean}>({action:"start",confirm:"yes",...fields,
        ...(website?{preview:token,...(ack?{websiteVerified:"yes"}:{})}:input.source==="manual"?{noSite:"yes"}:{})},controller)
      if(result!==null)throw Error("unknown start status")
      leaving=true
    }catch(cause){
      if(website&&cause instanceof IntakeError&&cause.issue==="confirm"){
        // Refresh stale site evidence without repeating the study request or
        // losing answers. The user sees the refreshed preview before launch.
        try{
          const refreshed=await send<CheckedSite>({action:"preview",...fields},controller)
          if(!refreshed)return
          setSiteCard(refreshed)
          setSigned({name,notes,ownerComparisons,token:refreshed.token,warning:refreshed.warning})
          setAck(false)
          setError("საიტის წინასწარი შემოწმების ვადა გავიდა. მონაცემები განვაახლეთ. გადაამოწმე და დაადასტურე კვლევა.")
        }catch{setError("ვებსაიტის ხელახლა შემოწმება ვერ მოხერხდა. შენი პასუხები შენარჩუნებულია. სცადე ხელახლა.")}
      }else setError(cause instanceof IntakeError?cause.message:"კვლევის დაწყება ვერ გადავამოწმეთ. ხელახლა ცდამდე შეამოწმე მიმოხილვა.")
    }finally{
      if(!leaving){active.current=null;setBusy(false)}
    }
  }

  return <form method="post" action="/research/action" className="cab-panel cab-editor fs-form fs-intake" onSubmit={submit}>
    <div className="fs-intro">
      <span className="cab-tag">ბრენდის უფასო კვლევა</span>
      <h1 ref={heading} tabIndex={-1}>{editing?"შეასწორე ცნობები":website?"რა გავიგეთ საიტიდან":"შენი ბრენდი"}</h1>
    </div>
    {editing?<>
      <label>ბრენდის სახელი<input required maxLength={100} value={facts.name} onChange={e=>setFacts({...facts,name:e.target.value})}/></label>
      {(["offer","audience"] as const).map(key=>info[key]&&<label key={key}>{answerLabels[key]}
        <textarea required rows={3} value={facts[key]} maxLength={key==="offer"?400:260} onChange={e=>setFacts({...facts,[key]:e.target.value})}/>
      </label>)}
      <div className="cab-actions">
        <button type="submit" className="cab-button" disabled={!name}>ცნობების შენახვა</button>
        <button type="button" className="cab-tool" onClick={back}>მისამართის შეცვლა</button>
      </div>
    </>:<>
      <div className="fs-review">
        <strong>{name}</strong>
        {website?<><bdi dir="ltr">{website}</bdi>
          {facts.offer&&<p>{facts.offer}</p>}
          {facts.audience&&<p><span>მომხმარებელი · </span>{facts.audience}</p>}
        </>:<p>{input.notes}</p>}
        <button className="cab-tool" type="button" disabled={busy} onClick={()=>{
          if(!website)return back()
          setEditing(true);setAck(false);setError("")
        }}>ცნობების შესწორება</button>
      </div>
      {website&&<details className="fs-source" open={warning?true:undefined}>
        <summary>საიტის წინასწარი ხედი</summary>
        <PreviewCard info={siteCard}/>
      </details>}
      {info.questions.map(q=><label key={q.id} className="fs-question">
        {q.text}
        {q.reason&&<span className="cab-help">{q.reason}</span>}
        <textarea required={q.required} rows={2} maxLength={200} readOnly={busy}
          value={answers[q.id]??""} placeholder={q.required?"ჩაწერე მოკლე პასუხი":"თუ ჯერ არ იცი, შეგიძლია გამოტოვო"}
          onChange={e=>setAnswers({...answers,[q.id]:e.target.value})}/>
      </label>)}
      <label className="fs-question">
        ვის გადარებენ მყიდველები?
        <span className="cab-help">არასავალდებულო · მიუთითე ბრენდის სახელი ან ბმული.</span>
        <input type="text" name="ownerComparisons" maxLength={500} readOnly={busy}
          value={comparisons} onChange={e=>setComparisons(e.target.value)}/>
      </label>
      {warning&&<div className="fs-check-alert cab-alert">
        <p role="alert">{warning}</p>
        <label><input type="checkbox" required name="websiteVerified" value="yes" disabled={busy} checked={ack} onChange={e=>setAck(e.target.checked)}/>
          <span>ვადასტურებ, რომ <bdi dir="ltr">{website}</bdi> სწორი მისამართია.</span></label>
      </div>}
      <p className="cab-help">უფასო კვლევა ერთ ბრენდზე ტარდება. დადასტურების შემდეგ ამ ტარიფზე ბრენდსა და ვებსაიტს ვეღარ შეცვლი.</p>
      {error&&<p role="alert" className="cab-alert">{error} <a href="/cabinet?tab=overview">მიმოხილვა →</a></p>}
      <div className="cab-actions">
        <button type="submit" className="cab-button" disabled={!ready||busy}>{busy?"ვამოწმებთ…":"დაადასტურე და დაიწყე კვლევა →"}</button>
        {website&&<button type="button" className="cab-tool" disabled={busy} onClick={back}>მისამართის შეცვლა</button>}
      </div>
    </>}
  </form>
}

export function Retry({supplement,remaining=1400}:{supplement:boolean;remaining?:number}){
  const [busy,setBusy]=useState(false)
  return <form className="cab-editor" action="/research/action" method="post" onSubmit={()=>setBusy(true)}>
    <input type="hidden" name="action" value="retry"/><input type="hidden" name="confirm" value="yes"/>
    {supplement&&remaining>=12&&<label>თუ საიტი არ იხსნება, ამავე ბრენდის აღწერაც საკმარისია<textarea name="notes" minLength={12} maxLength={remaining} rows={3}/></label>}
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
