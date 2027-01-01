"use client"

import {useEffect, useState, useRef, type ReactNode} from "react"
import {SOCIAL_CHANNEL_NAMES as names, SOCIAL_CHANNELS} from "../../core/domain/operating-policy"
import type {StudioMeta} from "../../infrastructure/meta/studio-meta"
import type {StudioSnapshot} from "../../lib/brand/studio-model"
import type {ChannelReport,Network} from "../../blueprints/social/strategy/channel-study"
import {Presentation} from "./presentation"

export type StudioContext = {
  brandId:string
  brandName?:string|undefined
  meta?: StudioMeta|null|undefined
  linkedin?:boolean|undefined
  receipt?:string|null|undefined
  outcome?:string|undefined
}
type Intake=NonNullable<StudioSnapshot["intake"]>
type History=StudioSnapshot["previousResearch"]
type Study=NonNullable<StudioSnapshot["study"]>
const connectionUrl="/cabinet?tab=connections"
const list=(channels: readonly Network[])=>channels.map(n=>names[n]).join(", ")
const changes=(active: Network[], before:Network[])=>{
  const added=active.filter(k=>!before.includes(k)), removed=before.filter(k=>!active.includes(k))
  return [added.length?"დაემატა "+list(added)+".":"",removed.length?"აღარ არის დაკავშირებული "+list(removed)+".":""].filter(Boolean).join(" ")
}
const feedback: Record<string,string> = {
  cancelled:"დაკავშირება გაუქმდა. შენახული კვლევა უცვლელია.",
  failed:"დაკავშირება ვერ დასრულდა. გადაამოწმე გვერდი და სცადე ხელახლა.",
  mismatch:"არჩეული ანგარიში არ ემთხვევა ამ ბრენდის გვერდს. გადაამოწმე არჩევანი.",
  limited:"ზოგიერთი სტატისტიკა მიუწვდომელია. კვლევაში მხოლოდ ხელმისაწვდომ მონაცემებს გამოვიყენებთ.",
  permissions:"საჭირო ნებართვები ვერ მივიღეთ. გადაამოწმე არჩეული გვერდი და წვდომა.",
  expired:"არჩევისთვის განკუთვნილი დრო ამოიწურა. დაიწყე დაკავშირება თავიდან.",
  occupied:"ხელმისაწვდომი გვერდები უკვე დაკავშირებულია. სხვა ბრენდზე გადასატანად ჯერ გათიშე სასურველი გვერდი იმ ბრენდის კავშირებიდან.",
  empty:"გვერდი ვერ მოიძებნა. გადაამოწმე, რომ მასზე წვდომა გაქვს.",
}
export function Outcome({value}:{value:string|undefined}){
  return value && Object.hasOwn(feedback,value)?<p role="status">{feedback[value]}</p>:null
}
function Cover({tag,title,children}:{tag:string;title:string;children:ReactNode}){
  return <div className="sp-cover">
    <svg className="sp-wave" aria-hidden="true" viewBox="0 0 540 300" preserveAspectRatio="none" fill="none" stroke="currentColor">
      {Array.from({length:30},(_,i)=><path key={i} opacity={0.13+(i%7)*.022}
        d={"M-10 "+(92+i*7)+" C138 "+(-95+i*7)+" 203 "+(287+i*4)+" 320 "+(111+i*5)+" S487 "+(50+i*9)+" 555 "+(-35+i*8)}/>)}
    </svg>
    <div className="sp-byline"><b>UNDA</b> {tag}</div><h2>{title}</h2>{children}
  </div>
}
function Mark({channel}:{channel:Network}){
  return <svg aria-hidden="true" className="sp-icon" width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none">
    {channel==="facebook"?<path fill="currentColor" stroke="none" d="M22 12a10 10 0 1 0-11.56 9.88v-6.96H7.9v-2.9h2.54V9.83c0-2.5 1.48-3.89 3.74-3.89 1.1 0 2.23.2 2.23.2v2.44h-1.26c-1.23 0-1.6.76-1.6 1.54v1.9h2.72l-.44 2.9h-2.28v6.96A10 10 0 0 0 22 12Z"/>:
      channel==="instagram"?<><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17" cy="7" r=".45"/></>:
      <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 10v7M8 7h.1M12 17v-7m0 3c1-4 5-4 5 0v4"/></>}
  </svg>
}
// A click opens only the chosen provider. A successful callback changes
// the intake, but cannot submit a research, strategy or publication request.
export function Connect({ctx,active,accountNames,disabled=false,extra=false,selectedOnly=false}:{
 ctx:StudioContext;active:Network[];accountNames?:Intake["names"];disabled?:boolean;extra?:boolean;selectedOnly?:boolean
}){
 const {meta,brandId}=ctx
 const [pending,setPending]=useState<Network|null>(null)
 const [message,setMessage]=useState("")
 const [handle,setHandle]=useState("")
 const sending=useRef(false)
 useEffect(()=>{
   const back=(e:PageTransitionEvent)=>{if(e.persisted){sending.current=false;setPending(null)}}
   window.addEventListener("pageshow",back)
   return ()=>window.removeEventListener("pageshow",back)
 },[])
 const busy=disabled||!!pending
 async function connect(key:Network){
   if(busy||sending.current||active.includes(key))return
   const item=key==="linkedin"?null:meta?.[key]
   const username=handle.trim().replace(/^@/,"")
   if(key==="instagram"&&meta?.instagram?.needsName&&(!/^[a-zA-Z0-9_.]{1,30}$/.test(username)||/^\.|\.\.|\.$/.test(username))){
     setMessage("ჩაწერე ამ Facebook-გვერდთან დაკავშირებული Instagram-ის მომხმარებლის სახელი.");return
   }
   if(key!=="linkedin"&&!item)return
   setMessage("");sending.current=true;setPending(key)
   try {
     const res=item?await fetch(item.url,{method:"POST",body:new URLSearchParams({action:"studio",csrf:item.csrf,
       ...(key==="instagram"&&meta?.instagram?.needsName?{username}:{})}),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(25000)}):
       await fetch("/api/social/connections/linkedin",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({brandId}),redirect:"error",signal:AbortSignal.timeout(25000)})
     if(!res.ok)throw Error()
     const data=await res.json()
     if(!item&&data.connected===true){window.location.replace("/cabinet?tab=brand");return}
     const dest=new URL(item?data.url:data.authUrl)
     if(dest.protocol!=="https:"||dest.username||dest.password||(item&&dest.origin!=="https://www.facebook.com"))throw Error()
     window.location.assign(dest.href)
   }catch{
     sending.current=false;setPending(null)
     setMessage("ავტორიზაცია ვერ გაიხსნა. გადაამოწმე ინტერნეტკავშირი ან სცადე ხელახლა კავშირების გვერდიდან.")
   }
 }
 const available=SOCIAL_CHANNELS.filter(key=>selectedOnly?active.includes(key):!extra||!active.includes(key))
 if(!available.length)return null
 const direct=(!!meta||ctx.linkedin)&&!selectedOnly
 if(extra&&!direct)return <a href={connectionUrl}>კავშირების მართვა →</a>
 const hasFB=!!meta?.page&&active.includes("facebook")
 return <div className="sp-picker">
   <ul className="sp-list" aria-label={extra?"დამატებითი გვერდები":"სოციალური გვერდების მდგომარეობა"}>
    {available.map(key=>{
     const linked=active.includes(key)
     const can=key==="linkedin"?ctx.linkedin:key==="instagram"?hasFB&&meta?.instagram:meta?.facebook
     const info=linked?accountNames?.[key]||(key==="facebook"?meta?.page:key==="instagram"&&meta?.username?"@"+meta.username:""):
       key==="facebook"?"აირჩიე ბრენდის გვერდი და მისი ბიზნესპორტფელი. სხვა ბრენდებისთვის საჭირო გვერდები, ანგარიშები და ბიზნესპორტფელები მონიშნული დატოვე.":key==="linkedin"?"აირჩიე პირადი პროფილი ან კომპანიის გვერდი.":
       hasFB?"აირჩიე პროფესიული ანგარიში, რომელიც მიბმულია გვერდზე „"+meta?.page+"“.":"ჯერ დააკავშირე შესაბამისი Facebook-გვერდი."
     return <li key={key} className={linked?"rs-connected":""}>
       <Mark channel={key}/><div className="sp-account"><strong>{names[key]}</strong>{info&&<p>{info}</p>}</div>
       {linked?<span>დაკავშირებულია</span>:can?<div className="sp-launch">
         {key==="instagram"&&meta?.instagram?.needsName&&<label>Instagram-ის სახელი
           <input value={handle} placeholder="@username" maxLength={31} autoComplete="off" spellCheck={false} onChange={e=>{setHandle(e.currentTarget.value);setMessage("")}}/>
         </label>}
         <button type="button" className={key==="facebook"&&!active.length?"cab-button":"sp-link"} disabled={busy} onClick={()=>void connect(key)}>
           {pending===key?"ავტორიზაცია იხსნება…":key==="facebook"?"Facebook-ის გვერდის არჩევა ↗":key==="instagram"?"Instagram-ის დაკავშირება ↗":"LinkedIn-ის დაკავშირება ↗"}
         </button>
       </div>:direct&&(key!=="instagram"||hasFB)?<a href={connectionUrl}>{names[key]} · კავშირის მართვა →</a>:null}
     </li>
    })}
   </ul>
   {message&&<p role="alert">{message} <a href={connectionUrl}>კავშირები →</a></p>}
   {direct&&!selectedOnly&&<div className="sp-permission"><p>დაკავშირებისას არაფერი გამოქვეყნდება.</p>
     <details><summary>რა წვდომას ითხოვს UNDA?</summary>
       {meta&&<><p>Meta ითხოვს ბიზნესპორტფელის მართვის, არჩეული გვერდების სიის, სტატისტიკისა და მასალების წაკითხვის უფლებებს. Facebook-ის ნებართვა მოიცავს პოსტების შექმნას, შეცვლასა და წაშლას, მომხმარებლების მასალების წაკითხვას და კომენტარების წაშლასაც.</p>
       <p>Instagram-ის პროფესიული ანგარიშისთვის Meta ცალკე გთხოვს პროფილის, პუბლიკაციებისა და სტატისტიკის წაკითხვის და გამოქვეყნების უფლებას. კვლევაში ვიყენებთ ხელმისაწვდომ მაჩვენებლებს. პირად მიმოწერას არ ვკითხულობთ.</p></>}
       {ctx.linkedin&&<p>LinkedIn-ის ანგარიშს Zernio-ს მეშვეობით ვუკავშირდებით. ავტორიზაციისას გადაამოწმე პროფილი ან კომპანიის გვერდი და მოთხოვნილი უფლებები.</p>}
     </details></div>}
 </div>
}
function Findings({row}:{row:ChannelReport}){
 return <dl><dt>რას ვეყრდნობით</dt><dd>{row.evidence}</dd>
   <dt>რა რჩება გასარკვევი</dt><dd>{row.unknown}</dd>
   <dt>რეკომენდაცია</dt><dd>{row.advice}</dd></dl>
}
function Previous({previous}:{previous:History}){
 if(!previous)return null
 return <details className="sp-prior">
  <summary>წინა კვლევის ნახვა · ვერსია {previous.revision}</summary>
  <p>{list(previous.active)}</p>
  {previous.reports.map(r=><details key={r.channel}><summary>{names[r.channel]}</summary><p>{r.summary}</p><Findings row={r}/></details>)}
  {previous.document&&<details><summary>სრული პრეზენტაცია</summary><Presentation document={previous.document}/></details>}
 </details>
}
export function IntakeView({intake,ctx,previous,enabled,disabled,start}:{
 intake:Intake;ctx:StudioContext;previous:History;enabled:boolean;disabled:boolean;start:()=>void
}){
 const {active,changed}=intake, count=active.length
 const brand=ctx.brandName||"ბრენდი"
 const title=!count?"რომელი გვერდები შევისწავლოთ?":changed&&previous?"განვაახლოთ კვლევა?":
   count===1?"დავიწყოთ მხოლოდ "+list(active)+"-ით?":"დავიწყოთ არჩეული გვერდების კვლევა?"
 const scope=previous&&changes(active,previous.active)
 const direct=!!ctx.meta||ctx.linkedin
 const picker=<Connect active={active} ctx={ctx} accountNames={intake.names} disabled={disabled}/>
 return <section className="rs-intake sp-intake">
   <Cover tag={brand+" · ბრენდის კვლევა"} title={title}>
     {changed&&<p><b>კავშირები შეიცვალა. </b>{scope||"გადაამოწმე არჩეული გვერდები."}</p>}
     <p>{count?"შევისწავლით არჩეული გვერდების პუბლიკაციებსა და ხელმისაწვდომ შედეგებს.":"დააკავშირე ის გვერდები, რომლებზეც მუშაობა გსურს. დასაწყებად ერთიც საკმარისია."}
     {count<3&&" დანარჩენი არხების სპეციალისტებიც გეტყვიან, რამდენად სჭირდება შენს ბრენდს თითოეული მათგანი."}</p>
     {previous&&<p>ახალ შეფასებებს წინას შევადარებთ. კვლევა მხოლოდ შენი გადაწყვეტილებით განახლდება.</p>}
   </Cover>
   {!!count&&direct?<Connect active={active} ctx={ctx} selectedOnly accountNames={intake.names} disabled={disabled} />:picker}
   <div className="rs-intake-actions">
     {!!count&&enabled&&<button className="cab-button" type="button" disabled={disabled} onClick={start}>{previous&&changed?"კვლევის განახლება":"კვლევის დაწყება"}</button>}
     {(!direct||!!count)&&<a className={count?"rs-manage":"cab-button"} href={connectionUrl}>{count?"კავშირების მართვა":"გვერდების დაკავშირება"}</a>}
   </div>
   {!!count&&count<3&&direct&&<details className="sp-more"><summary>კიდევ ერთი გვერდის დამატება</summary><Connect extra ctx={ctx} active={active} disabled={disabled}/></details>}
   {intake.previous&&<p className="rs-saved">წინა კვლევა შენახულია.</p>}
   <Previous previous={previous}/>
 </section>
}

const stageCopy:Record<string,[string,string]>={
 sources:["რას იგებს მყიდველი შენს ბრენდზე?","ვეცნობით შენს მიერ მითითებულ წყაროებს და ვამოწმებთ, რისი დადასტურება შეგვიძლია."],
 understanding:["როგორ უხსნი მყიდველს შენს შეთავაზებას?","ვარკვევთ, რისი არჩევა შეუძლია მომხმარებელს და რა ინფორმაციის დაზუსტება დასჭირდება."],
 market_review:["კიდევ რას განიხილავს მყიდველი?","ვსწავლობთ ადგილობრივ და საერთაშორისო შეთავაზებებს და მათ პირობებს."],
 specialists:["რას გვეუბნება შენი სოციალური გვერდები?","სამივე ქსელის სპეციალისტები აფასებენ ხელმისაწვდომ მონაცემებს. დანარჩენი არხებისთვის არკვევენ, რამდენად მნიშვნელოვანია ისინი შენი ბრენდისთვის."],
 audiences:["ვის სჭირდება შენი შეთავაზება?","ვარკვევთ, რა განსხვავებულ სიტუაციებში შეიძლება სჭირდებოდეს მყიდველს შენი დახმარება."],
 buyer_decision:["რა ეხმარება მყიდველს არჩევანში?","ვარკვევთ, რას ადარებს მყიდველი და რა უშლის ხელს გადაწყვეტილების მიღებაში."],
 profiles:["ვის რა უნდა ავუხსნათ?","თითოეული სავარაუდო აუდიტორიისთვის ვარჩევთ, რომელი ინფორმაციის მიწოდება იქნება ყველაზე სასარგებლო."],
 envelope:["რა დადასტურდა და რა დარჩა გასარკვევი?","ვაჯამებთ მიგნებებს და გამოვყოფთ კითხვებს, რომლებზეც პასუხი შენს გამოცდილებას მოითხოვს."],
 presentation:["რა გავიგეთ შენს ბრენდზე?","სტრატეგიული დირექტორი ამზადებს პრეზენტაციას. მასში სამივე არხის სპეციალისტის დასკვნებსაც ნახავ."],
}
const tbilisiDate=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Tbilisi",day:"2-digit",month:"2-digit",year:"numeric"})
function captureDate(value?:string){
 if(!value||!Number.isFinite(Date.parse(value)))return ""
 const parts=tbilisiDate.formatToParts(new Date(value))
 return " · "+["day","month","year"].map(field=>parts.find(part=>part.type===field)?.value).join(".")
}
function displayPrice(value:string){
 // Localize only an isolated amount. A seller's wording may qualify a price.
 const match=/^(\d{1,12})(?:\.(\d{1,4}))?\s+GEL$/.exec(value.trim())
 if(!match)return value
 const whole=match[1]!.replace(/\B(?=(\d{3})+(?!\d))/g,"\u00a0")
 return whole+(match[2]?","+match[2]:"")+"\u00a0₾"
}
export function ProgressView({study,brandName,previous}:{study:Study;brandName:string;previous:History}){
 const p=study.progress
 const [title,sub]=study.status==="queued"&&!p?.sources?
   ["კვლევის დავალება მიღებულია","გუნდი სამუშაოდ ემზადება. კვლევის ხელახლა დაწყება საჭირო არ არის."]:
   stageCopy[study.stage??""]??["კვლევა მიმდინარეობს","გუნდი შენს ბრენდს სწავლობს."]
 const preview=p?.preview
 // Paid Studio persists channel assessments before it builds audience hypotheses.
 const assessed=study.stage==="buyer_decision"&&p&&p.audiences>0
 return <div className="sp-progress">
   <div aria-live="polite" aria-atomic="true"><Cover tag={brandName+" · კვლევა მიმდინარეობს"} title={title}>
     <p>{assessed&&"დაკავშირებული გვერდების ხელმისაწვდომი მონაცემები უკვე შევისწავლეთ. "}{sub}</p>
   </Cover></div>
   <p className="sp-muted">შეგიძლია გვერდი დახურო და მოგვიანებით დაბრუნდე. კვლევა გაგრძელდება.</p>
   {p&&!!(p.sources||p.comparisons||p.audiences)&&<div className="sp-numbers">
     {p.sources>0&&<div><b>{p.sources}</b>შენახული წყარო</div>}
     {p.comparisons>0&&<div><b>{p.comparisons}</b>შეთავაზება</div>}
     {p.audiences>0&&<div><b>{p.audiences}</b>სავარაუდო აუდიტორია</div>}
   </div>}
   {preview&&!!preview.offers.length&&<section className="sp-facts">
    <h3>რა შედის ფასში?</h3>
    <p>მოდელები და კომპლექტაცია შეიძლება განსხვავდებოდეს. ამიტომ მხოლოდ ფასი საკმარისი არ არის. ვადარებთ, რას იღებს მყიდველი და რა პირობებით.</p>
    {preview.offers.map((row,i)=><div key={i} className="sp-offer">
      <div><b>{row.name}</b><small>{row.source}{captureDate(row.capturedAt)}</small></div>
      <p>{row.offer}</p>{row.price&&<span className="sp-price">{displayPrice(row.price)}</span>}
    </div>)}
   </section>}
   {preview?.question&&<section className="sp-question"><small>კითხვა, რომელსაც ვიკვლევთ</small><h3>{preview.question}</h3></section>}
   <Previous previous={previous}/>
 </div>
}

export function NetworkReview({study,previous,ctx,disabled=false}:{
 study:NonNullable<StudioSnapshot["channelStudy"]>;previous?:History;ctx?:StudioContext;disabled?:boolean
}){
 const scope=previous&&changes(study.active,previous.active)
 return <section className="rs-networks">
  <h2>სოციალური არხების შეფასება</h2>
  {previous&&<div className="sp-changed"><b>რა შეიცვალა წინა კვლევასთან შედარებით?</b>
   <p>{scope||"არხების შემადგენლობა იგივეა."} თითოეული არხის ქვემოთ შეგიძლია ორი შეფასება შეადარო.</p></div>}
  {study.status==="failed"&&<p role="alert">არხების კვლევა შეჩერდა. დასრულებული შეფასებები შენახულია.</p>}
  {study.reports.map(row=>{
    const old=previous?.reports.find(r=>r.channel===row.channel)
    return <article key={row.channel}>
     <div className="rs-channel-title"><h3><Mark channel={row.channel}/>{names[row.channel]}</h3>
       <small className={row.connected?"rs-connected":undefined}>{row.connected?"დაკავშირებულია":"დაუკავშირებელია"}</small>
     </div>
     <div className="rs-channel-findings">
       <strong>{row.summary}</strong>
       <details className="sp-detail"><summary>საფუძველი და რეკომენდაცია</summary><Findings row={row}/></details>
       {old&&<details className="sp-detail sp-pair"><summary>წინა შეფასებასთან შედარება</summary><div>
         {[old,row].map((r,i)=><section key={i}><b>{i?"ახლა":"წინა კვლევა"} · {r.connected?"დაკავშირებული":"დაუკავშირებელი"}</b>
           <p>{r.summary}</p><Findings row={r}/></section>)}
       </div></details>}
     </div>
    </article>
  })}
  {study.status==="ready"&&<>
    <p className="sp-scope">{study.active.length?"სტრატეგიისთვის არჩეულია "+list(study.active)+".":"სტრატეგიის მომზადებამდე დააკავშირე ერთი გვერდი მაინც."}</p>
    {ctx&&study.active.length<3&&(ctx.meta||ctx.linkedin)?
      <details className="sp-more"><summary>{study.active.includes("facebook")&&!study.active.includes("instagram")&&ctx.meta?.instagram?
       "Instagram-ის ან სხვა გვერდის დამატება":"კიდევ ერთი გვერდის დამატება"}</summary>
        <p>დაკავშირების შემდეგ კვლევის განახლებას შენ გადაწყვეტ. ეს ვერსია შენახული დარჩება.</p>
        <Connect ctx={ctx} active={study.active} extra disabled={disabled}/>
      </details>:<a className="sp-link" href={connectionUrl}>კავშირების მართვა →</a>}
  </>}
 </section>
}
export function StudioResult({view,ctx,disabled,children}:{view:StudioSnapshot;ctx:StudioContext;disabled:boolean;children:ReactNode}){
 const study=view.study!, doc=study.presentation
 return <div className="sp-result">
   <Cover tag={(ctx.brandName||"ბრენდი")+" · კვლევა მზადაა"} title={doc?.title||"გაეცანი გუნდის დასკვნებს"}>
    {doc?.lead&&<p>{doc.lead}</p>}
   </Cover>
   {view.channelStudy&&<NetworkReview study={view.channelStudy} previous={view.previousResearch} ctx={ctx} disabled={disabled}/>}
   <details className="sp-full"><summary>სრული კვლევის წაკითხვა</summary>{children}</details>
 </div>
}
