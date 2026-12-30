"use client"

import Image from "next/image"
import {VIDEO_10S_CREDITS} from "../../application/subscriptions/catalog.mjs"
import type {ReelDirection as Direction} from "../../blueprints/social/reels"
import {flowVoices} from "../../blueprints/social/reels/voices"
import {useCallback,useEffect,useId,useRef,useState} from "react"

type Props={brand:string; concept:string; attached:string[]}
type Profile={signature:string; voice:string; flowVoice:string}
type Memory={feedback:string; observation:string; audience:string}
type Brief={concept:string; goal:string}
export type ReelItem=Memory & {
  id:string; createdAt:string; state:"queued"|"directing"|"script"|"render"|"rendering"|"ready"|"failed"|"unknown"
  concept:string; photoId:string|null; photoIds?:string[]; embeddedReference?:boolean; direction:Direction|null; studioDirections?:Direction[]|null; seconds?:number|null; flowPrompt:string
  costUsd:number|null; failure:string|null; audio:boolean|null; chargedCredits:number
  inspection:"queued"|"running"|"done"|"failed"|"unknown"|null; inspectionNote:string|null
}
type Budget={reserve?:{total:number;usingCurrent:boolean};availableCredits:number;periodEnd:string;continues:boolean}
type WeeklyBrief={id:string;title:string;concept:string;date:string}
export type ReelSnapshot=Profile & {weekly?:WeeklyBrief[];available?:string[];concepts:Brief[];items:ReelItem[];budget:Budget|null}
type Command=({action:"profile"} & Profile) | ({action:"feedback";id:string} & Memory)
  | ({action:"direct";approve:true} & Brief & ({photoIds:string[]}|{photoId:null})) | {action:"inspect";id:string;approve:true}
  | {action:"references";id:string;photoIds:string[];approve:true;credits:number}
  | {action:"render";photoIds?:string[];id:string;approve:true;credits:number}
type Send=(command:Command)=>void
const path="/cabinet/brand?reel="
const photo=(id:string)=>"/cabinet/brand?visual=asset&id="+encodeURIComponent(id)
const labels={
  queued:"სცენარი რიგშია",directing:"სცენარი მზადდება",script:"სცენარი მზადაა",
  render:"ვიდეო რიგშია",rendering:"ვიდეო მზადდება",ready:"ვიდეო მზადაა",failed:"მომზადება შეჩერდა",unknown:"სტატუსი დასაზუსტებელია",
}
const inspecting=(item:ReelItem)=>item.inspection==="queued"||item.inspection==="running"
const pending=(item:ReelItem)=>["queued","directing","render","rendering"].includes(item.state)||inspecting(item)
const date=new Intl.DateTimeFormat("en-GB",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Tbilisi"})
const goal="ყურადღების მიქცევა და ბრენდის გვერდის დათვალიერების სურვილი"

const approvals={
  references:["ვადასტურებ ამ გამოსახულებებით კვირის ვიდეოს შექმნას.",`არჩეული მასალა გადაეცემა Google-ს. დადასტურებული გეგმის ფარგლებში ერთი ვიდეოს მომზადება ავტომატურად დაიწყება, როცა ${VIDEO_10S_CREDITS} კრედიტი ხელმისაწვდომი იქნება.`,"რეფერენსების დადასტურება"],
  direct:["ვადასტურებ ერთი სცენარის მომზადებას.","სცენარს OpenAI მოამზადებს. ამ სცენარით ვიდეოს შექმნას ცალკე დაადასტურებ. სცენარზე კრედიტები არ იხარჯება.","სცენარის მომზადება"],
  render:["ვადასტურებ ამ სცენარით ერთი ვიდეოს შექმნას.",`არჩეული გამოსახულებები გადაეცემა Google-ს. ვიდეოს მომზადებისას ${VIDEO_10S_CREDITS} კრედიტი დაიჯავშნება. კრედიტები მხოლოდ მაშინ ჩამოგეჭრება, როცა ვიდეო მზად იქნება.`,`ვიდეოს შექმნა · ${VIDEO_10S_CREDITS} კრედიტი`],
  inspect:["ვადასტურებ ვიდეოს ერთჯერად შეფასებას.","Google-ს ვიდეოსა და სცენარს გადასამოწმებლად გადავცემთ. შეფასებაზე კრედიტები არ იხარჯება.","ვიდეოს შეფასება"],
} as const
function Approve({action,blocked,confirm}:{action:keyof typeof approvals;blocked:boolean;confirm:()=>void}){
  const [agreed,agree]=useState(false)
  const [consent,info,label]=approvals[action]
  return <div className="reel-approve">
    <label>
      <input type="checkbox" checked={agreed} disabled={blocked} onChange={e=>agree(e.target.checked)}/>
      <span>{consent}<small>{info}</small></span>
    </label>
    <button type="button" className="cab-button" disabled={!agreed||blocked} onClick={()=>{if(agreed&&!blocked){agree(false);confirm()}}}>
      {label}
    </button>
  </div>
}

const styleKey=(p:Profile)=>JSON.stringify([p.signature,p.voice,p.flowVoice])
function BrandStyle({profile,draft,edit,disabled,send}:{
  profile:Profile;draft:Profile|null;edit:(draft:Profile|null)=>void;disabled:boolean;send:Send
}){
  const {signature,voice,flowVoice}=draft??profile
  const changed=draft&&styleKey(draft)!==styleKey(profile)
  const invalid=/[@＠<>]/u.test(voice)
  const chosen=flowVoices.find(v=>v.name===flowVoice)
  return <details className="reel-fold">
    <summary>ბრენდის ხელწერა და ხმა{profile.flowVoice&&" · "+profile.flowVoice}{changed&&" · შესანახია"}</summary>
    <div className="reel-stack">
      <small>შენახული არჩევანი ამ ბრენდის მომდევნო სცენარებზე იმოქმედებს. თუ ველებს ცარიელს დატოვებ, გადაწყვეტილებას რეჟისორი მიიღებს.</small>
      <label>რით გვიცნობს მაყურებელი?
        <textarea value={signature} maxLength={600} rows={2} disabled={disabled} onChange={e=>edit({voice,flowVoice,signature:e.target.value})}
          placeholder="გვესმის სახელოსნოს ხმა. კამერა ხელებს მიჰყვება."/>
      </label>
      <label>როგორ ჟღერს მთხრობელის ხმა?
        <textarea value={voice} maxLength={240} rows={2} disabled={disabled} aria-invalid={invalid} onChange={e=>edit({signature,flowVoice,voice:e.target.value})}
          placeholder="მშვიდი ხმა, ხუმრობამდე მცირე პაუზა."/>
      </label>
      {invalid&&<small role="alert">აღწერიდან ამოიღე @ და კუთხური ფრჩხილები.</small>}
      <small>Omni ხმას აღწერით ქმნის. სხვადასხვა ვიდეოში ტემბრი შეიძლება შეიცვალოს.</small>
      <label>Google Flow-ს ხმა · სურვილისამებრ
        <select value={flowVoice} disabled={disabled} onChange={e=>edit({signature,voice,flowVoice:e.target.value})}>
          <option value="">რეჟისორის არჩევანი</option>
          {flowVoices.map(v=><option key={v.name} value={v.name}>{v.name} · {v.description}</option>)}
        </select>
      </label>
      {chosen&&<small>Flow-ში აირჩიე {chosen.name} ({chosen.description}). {voice.trim()?"აქ უპირატესობა შენს აღწერას ექნება.":"აქ რეჟისორი ამ ხმის აღწერას გაითვალისწინებს."}</small>}
      <div className="reel-row"><button type="button" className="cab-button" disabled={!changed||invalid||disabled}
        onClick={()=>send({action:"profile",signature:signature.trim(),voice:voice.trim(),flowVoice:flowVoice.trim()})}>ხელწერის შენახვა</button>
        {changed&&<button type="button" disabled={disabled} className="cab-tool" onClick={()=>edit(null)}>ცვლილების გაუქმება</button>}
      </div>
    </div>
  </details>
}

function References({images,ids,pick,disabled}:{images:string[];ids:string[];pick:(ids:string[])=>void;disabled:boolean}){
  if(!images.length)return <small role="status">ვიდეოსთვის საჭიროა 1–3 გამოსახულება. ჯერ მოამზადე ვიზუალი პოსტებში და განაახლე სტატუსი.</small>
  return <fieldset className="reel-photos" disabled={disabled}>
    <legend>აირჩიე 1–3 გამოსახულება · არჩეულია {ids.length}</legend>
    {images.map((id,i)=>{
      const index=ids.indexOf(id)
      return <button type="button" key={id} aria-pressed={index>=0} disabled={index<0&&ids.length>=3}
        onClick={()=>pick(index>=0?ids.filter(x=>x!==id):[...ids,id])}>
        <Image unoptimized src={photo(id)} width={80} height={80} alt={"ფოტო "+(i+1)}/>
        {index>=0?`✓ ${index+1}`:"არჩევა"}
      </button>
    })}
  </fieldset>
}
function WeeklyReferences({brief,images,disabled,send}:{brief:WeeklyBrief;images:string[];disabled:boolean;send:Send}){
  const [ids,pick]=useState<string[]>([])
  const valid=ids.length>0&&ids.length<=3&&ids.every(id=>images.includes(id))
  return <details className="reel-fold">
    <summary>{brief.date} · {brief.title} · ელოდება რეფერენსს</summary>
    <p className="reel-speech">{brief.concept}</p>
    <References images={images} ids={ids} pick={pick} disabled={disabled}/>
    <Approve key={ids.join()} action="references" blocked={disabled||!valid}
      confirm={()=>send({action:"references",id:brief.id,photoIds:ids,approve:true,credits:VIDEO_10S_CREDITS})}/>
  </details>
}

function NewReel({source,seeds,disabled,send,profileKey}:{source:Props;seeds:Brief[];disabled:boolean;send:Send;profileKey:string|null}){
  const [concept,write]=useState(seeds[0]?.concept||source.concept)
  const [target,aim]=useState(seeds[0]?.goal||goal)
  const [photoIds,pick]=useState<string[]>([])
  const [extra,options]=useState<string[]>([])
  const images=[...new Set([...source.attached,...extra])]
  const input={concept:concept.trim(),goal:target.trim(),...(photoIds.length?{photoIds}:{photoId:null})}
  const blocked=disabled||photoIds.length>3||!photoIds.every(id=>images.includes(id))||!input.concept||concept.length>3000||target.length>300
  function copyDraft(){
    const field=document.querySelector<HTMLTextAreaElement>("#weekly-copy")
    if(field?.value.trim()||!field){write(field?.value??source.concept);aim(goal)}
    const chosen=Array.from(field?.form?.querySelectorAll<HTMLInputElement>('input[name="visual"]')??[],i=>i.value)
    options([...new Set([...source.attached,...chosen])])
    pick([])
  }
  return <div className="reel-stack">
    <div className="reel-row">
      {seeds.length>0&&<select aria-label="კვირის ჩანაფიქრის არჩევა" disabled={disabled} value="" onChange={e=>{
        const seed=seeds[+e.target.value]
        if(seed){write(seed.concept);aim(seed.goal||goal);pick([])}
      }}>
        <option value="" disabled>კვირის ჩანაფიქრის არჩევა</option>
        {seeds.map((seed,i)=><option key={i} value={i}>{i+1}. {seed.concept.slice(0,65)}</option>)}
      </select>}
      <button type="button" className="cab-tool" disabled={disabled} onClick={copyDraft}>კვირის ჩანაწერის გადმოტანა</button>
    </div>
    <label>რომელი ამბავი გადავიღოთ?
      <textarea value={concept} rows={5} maxLength={3000} disabled={disabled} onChange={e=>write(e.target.value)} placeholder="მოკლედ აღწერე ჩანაფიქრი და მთავარი მომენტი."/>
    </label>
    {concept.length>3000&&<small role="alert">ამოარჩიე ერთი ამბავი. ტექსტი შეამოკლე 3 000 სიმბოლომდე.</small>}
    <label>რა რეაქციას ველით?
      <textarea value={target} rows={2} maxLength={300} disabled={disabled} onChange={e=>aim(e.target.value)}/>
    </label>
    {target.length>300&&<small role="alert">მიზანი შეამოკლე 300 სიმბოლომდე.</small>}
    <small>სცენარის მომზადება შეგიძლია იდეით დაიწყო. ვიდეოს შექმნამდე 1–3 რეფერენსი დაგჭირდება.</small>
    <References images={images} ids={photoIds} pick={pick} disabled={disabled}/>
    {profileKey===null?<small role="status">ჯერ შეინახე ან გააუქმე ბრენდის ხელწერის ცვლილება.</small>:
      <Approve key={JSON.stringify([input,profileKey])} blocked={blocked} action="direct" confirm={()=>send({...input,action:"direct",approve:true})}/>}
  </div>
}

function Script({direction:d}:{direction:Direction}){
  return <div className="reel-stack">
    <div><small>მთავარი მომენტი</small><strong>{d.anchor}</strong></div>
    <ol className="reel-shots">
      {d.shots.map((shot,i)=><li key={i}>
        <span>{shot.seconds} წმ</span>
        <div>{shot.action&&<strong>{shot.action}</strong>}{shot.visual}
          {!shot.action&&shot.visual.length>=454&&!/[.!?…]$/u.test(shot.visual.trim())&&
            <small>პირვანდელი ტექსტი აქ წყდება. მთავარი მომენტი ზემოთ ცალკე წერია.</small>}
          {shot.sound&&<small>{shot.sound}</small>}</div>
      </li>)}
    </ol>
    {d.speech&&<div><small>ქართული ტექსტი</small><p className="reel-speech">{d.speech}</p></div>}
    {(d.voice||d.delivery)&&<div><small>ხმა და შესრულება</small>{[d.voice,d.delivery].filter(Boolean).join(" · ")}</div>}
    {d.signature&&<div><small>ბრენდის ხელწერა</small>{d.signature}</div>}
    {d.review&&<div><small>რას ვამოწმებთ ვიდეოში?</small>{d.review}</div>}
  </div>
}

function Flow({prompt}:{prompt:string}){
  const [note,notify]=useState("")
  async function copy(){
    try{await navigator.clipboard.writeText(prompt);notify("ტექსტი დაკოპირდა.")}
    catch{notify("მონიშნე ტექსტი და დააკოპირე ხელით.")}
  }
  return <details className="reel-fold">
    <summary>ტექსტი Google Flow-სთვის</summary>
    <div className="reel-stack">
      <small>Flow-ში გახსენი Add ingredients → Voices. ჩაწერე ქართული საცდელი ტექსტი Sample dialogue ველში (120 სიმბოლომდე), დააყენე შესრულების მანერა Customize performance-ში და დააჭირე Add to prompt-ს.</small>
      <textarea value={prompt} readOnly rows={6} aria-label="Google Flow-ს დავალება"/>
      <div className="reel-row"><button type="button" className="cab-tool" onClick={()=>void copy()}>ტექსტის კოპირება</button>
        {note&&<small role="status">{note}</small>}</div>
    </div>
  </details>
}

function Feedback({row,send,disabled}:{row:ReelItem;send:Send;disabled:boolean}){
  const [observation,observe]=useState(row.observation),[feedback,write]=useState(row.feedback),[audience,measure]=useState(row.audience)
  const changed=row.observation!==observation||row.feedback!==feedback||row.audience!==audience
  return <div className="reel-stack">
    <div><h3>რეჟისორის მეხსიერება</h3><small>შენი ჩანაწერები მხოლოდ ამ ბრენდის მომდევნო რილსებში დაგვეხმარება.</small></div>
    <label>რა გამოვიდა ვიდეოში?<textarea value={observation} rows={2} maxLength={1000} disabled={disabled} onChange={e=>observe(e.target.value)} placeholder="რომელი დეტალი გამოჩნდა ან დაიკარგა?"/></label>
    <label>რა შევინარჩუნოთ ან შევცვალოთ?<textarea value={feedback} rows={2} maxLength={1000} disabled={disabled} onChange={e=>write(e.target.value)} placeholder="მაგალითად, ეს ხმა მომწონს. ბოლო ფრაზას მოვხსნიდი."/></label>
    <label>აუდიტორიის რეაქცია · თუ უკვე იცი<textarea value={audience} rows={2} maxLength={1000} disabled={disabled} onChange={e=>measure(e.target.value)} placeholder="დაამატე მხოლოდ ამ რილსის შედეგები და დაკვირვების პერიოდი."/></label>
    <div><button className="cab-button" type="button" disabled={disabled||!changed}
      onClick={()=>send({action:"feedback",id:row.id,feedback:feedback.trim(),observation:observation.trim(),audience:audience.trim()})}>ჩანაწერის შენახვა</button></div>
  </div>
}

const itemNotes=(r:ReelItem)=>JSON.stringify([r.id,r.feedback,r.audience,r.observation])
function Result({row,brand,disabled,send,canPay,budget,images}:{images:string[];row:ReelItem;brand:string;disabled:boolean;send:Send;canPay:boolean;budget:Budget|null}){
  const url=path+"video&brand="+encodeURIComponent(brand)+"&id="+encodeURIComponent(row.id)
  const ready=row.state==="ready"
  const [ids,pick]=useState<string[]>([])
  const needsImages=!row.photoId&&!row.embeddedReference
  const missing=needsImages&&(!ids.length||ids.length>3||!ids.every(id=>images.includes(id)))
  return <div className="reel-stack">
    <div className="reel-row">
      <strong role="status">{labels[row.state]}</strong>
      {ready&&row.chargedCredits>0&&<small>ჩამოიჭრა {row.chargedCredits} კრედიტი</small>}
    </div>
    {!ready&&pending(row)&&<small>შეგიძლია გვერდი დატოვო. შედეგი აქ დაგხვდება.</small>}
    {row.state==="failed"&&<p role="alert" className="cab-alert">{row.failure||"მოთხოვნა ვერ დასრულდა. ავტომატურად აღარ ვცდით."}</p>}
    {row.state==="unknown"&&<p role="alert" className="cab-alert">ვიდეოს მიღება ვერ დავადასტურეთ. კრედიტები არ ჩამოგჭრია. მოთხოვნას ავტომატურად აღარ გავიმეორებთ.</p>}
    {ready&&<div className="reel-preview">
      <div>
        <video src={url} aria-label="რილსის პირადი წინასწარი ნახვა" controls playsInline preload="metadata"/>
        <a href={url} download={"unda-reel-"+row.id+".mp4"}>ვიდეოს ჩამოტვირთვა</a>
        {row.audio===false&&<small>ფაილში ხმის ჩანაწერი არ არის.</small>}
      </div>
      <Feedback key={itemNotes(row)} row={row} disabled={disabled} send={send}/>
    </div>}
    {ready&&row.inspection===null&&<details className="reel-fold">
      <summary>ვიდეოს შედარება სცენართან · სურვილისამებრ</summary>
      <Approve action="inspect" blocked={!canPay} confirm={()=>send({action:"inspect",id:row.id,approve:true})}/>
    </details>}
    {ready&&inspecting(row)&&<small role="status">სცენარს და ვიდეოს ვადარებთ. შეფასება აქ დაგხვდება.</small>}
    {ready&&row.inspectionNote&&<div><h3>AI-ის შეფასება</h3>
      <small>შეფასება შესაძლოა არაზუსტი იყოს. შეადარე ვიდეოს და დაამატე შენი დაკვირვება.</small>
      <p className="reel-speech">{row.inspectionNote}</p></div>}
    {ready&&(row.inspection==="unknown"||row.inspection==="failed")&&<p role="alert" className="cab-alert">
      {row.inspection==="failed"?"შეფასება ვერ დასრულდა.":"შეფასების სტატუსი ვერ დავადასტურეთ. ხარჯი შესაძლოა უკვე გაწეულია."} მოთხოვნას ავტომატურად აღარ გავიმეორებთ.
    </p>}
    <details className="reel-fold">
      <summary>საწყისი ჩანაფიქრი</summary>
      {(row.photoIds??(row.photoId?[row.photoId]:[])).map((id,i)=>
        <Image key={id} unoptimized src={photo(id)} alt={"რეფერენსი "+(i+1)} width={100} height={100}/>)}
      <p className="reel-speech">{row.concept}</p>
    </details>
    {row.direction&&(row.state==="script"?<>
      <Script direction={row.direction}/>
      {budget&&budget.availableCredits<(budget.reserve?.total??0)+VIDEO_10S_CREDITS&&<p role="status">
        ვიდეოს შესაქმნელად კიდევ {VIDEO_10S_CREDITS+(budget.reserve?.total??0)-budget.availableCredits} კრედიტი გჭირდება. სცენარი შენახულია.
        {" "}{budget.continues?"კრედიტები განახლდება":"გამოწერის გაგრძელების შემთხვევაში კრედიტები განახლდება"} {date.format(new Date(budget.periodEnd))} (თბილისის დრო).
      </p>}
      {needsImages&&<References images={images} ids={ids} pick={pick} disabled={disabled}/>}
      <Approve key={ids.join()} blocked={missing||!canPay||!budget||budget.availableCredits<(budget.reserve?.total??0)+VIDEO_10S_CREDITS} action="render"
        confirm={()=>send({action:"render",id:row.id,approve:true,credits:VIDEO_10S_CREDITS,...(needsImages?{photoIds:ids}:{})})}/>
    </>:<details className="reel-fold"><summary>სცენარი და ხმა{row.seconds ? " · "+Number(row.seconds.toFixed(1))+" წმ" : ""}</summary>
      {row.studioDirections?.length ? row.studioDirections.map((part,i)=>
        <div key={i}>{row.studioDirections!.length>1&&<strong>მონაკვეთი {i+1}</strong>}<Script direction={part}/></div>
      ) : <Script direction={row.direction}/>}
    </details>)}
    {row.flowPrompt&&<Flow prompt={row.flowPrompt}/>}
  </div>
}

const conflict="მონაცემები შეიცვალა. განაახლე სტატუსი და გადაამოწმე არჩეული ჩანაფიქრი."
function Workspace(props:Props){
  const {brand}=props
  const heading=useId()
  const [data,setData]=useState<ReelSnapshot|null>(null)
  const [selected,select]=useState<string|null>(null)
  const [draft,edit]=useState<Profile|null>(null)
  const [error,fail]=useState(""),[message,notify]=useState("")
  const [saving,save]=useState(false),[stale,markStale]=useState(false)
  const ctrl=useRef<AbortController|null>(null)
  const writing=useRef(false)
  const intent=useRef<{source:string;requestId:string}|null>(null)
  const request=useCallback(async(command?:Command)=>{
    if(writing.current)return
    ctrl.current?.abort()
    const controller=new AbortController()
    ctrl.current=controller
    if(command){writing.current=true;save(true);notify("")}
    try{
      let requestId:string|undefined
      if(command?.action==="direct"){
        const source=JSON.stringify(command)
        if(intent.current?.source!==source)intent.current={source,requestId:crypto.randomUUID()}
        requestId=intent.current.requestId
      }
      const response=await fetch(path+(command?"action":"list&brand="+encodeURIComponent(brand)),{
        cache:"no-store",signal:controller.signal,
        ...(command?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...command,brand,requestId})}:{}),
      })
      const body=await response.json().catch(()=>null)
      if(controller.signal.aborted)return
      if(!response.ok){
        if(response.status===402&&command?.action==="render"){
          markStale(true)
          fail("ვიდეოს შესაქმნელად საკმარისი კრედიტი აღარ არის. სცენარი შენახულია. განაახლე სტატუსი ბალანსის სანახავად.")
          return
        }
        if([401,403,404].includes(response.status)){
          setData(null);fail("");notify("")
          return
        }
        if(response.status>=500||response.status===409)markStale(true)
        fail(response.status===409?conflict:body?.message||(
          response.status===503?"რეჟისორი ამჟამად მიუწვდომელია.":response.status===429?"დაელოდე რამდენიმე წამს და განაახლე სტატუსი.":"მოთხოვნა ვერ შესრულდა. გადაამოწმე მონაცემები."))
        return
      }
      if(!Array.isArray(body?.items)||!Array.isArray(body?.concepts))throw Error("Invalid reel list")
      setData(body)
      fail("");markStale(false)
      if(command?.action==="direct"){intent.current=null;select(null)}
      if(command?.action==="profile"){edit(null);notify("ბრენდის ხელწერა შენახულია.")}
      if(command?.action==="references")notify("რეფერენსები შენახულია. დადასტურებული ვიდეოს სტატუსი კვირის გეგმაში გამოჩნდება.")
      if(command?.action==="feedback")notify("შეფასება ამ ბრენდის მეხსიერებაში შეინახა.")
    }catch{
      if(!controller.signal.aborted){
        markStale(true)
        fail(command?"პასუხი ვერ მივიღეთ. განაახლე სტატუსი და გადაამოწმე ისტორია. მოთხოვნას ავტომატურად არ გავიმეორებთ.":"რილსები ვერ ჩაიტვირთა. განაახლე სტატუსი.")
      }
    }finally{
      if(command){writing.current=false;if(!controller.signal.aborted)save(false)}
    }
  },[brand])
  useEffect(()=>{
    const timer=setTimeout(()=>void request(),0)
    return ()=>{clearTimeout(timer);ctrl.current?.abort()}
  },[request])
  const active=data?.items.some(pending)??false
  useEffect(()=>{
    if(!active||saving||stale)return
    const timer=setTimeout(()=>void request(),6000)
    return ()=>clearTimeout(timer)
  },[active,data,request,saving,stale])
  if(!data&&!error)return null
  const selectedItem=selected==="new"?null:data?.items.find(item=>item.id===selected)??data?.items[0]
  const profileKey=data?styleKey(data):""
  const disabled=saving||stale
  const send:Send=command=>{if(!disabled)void request(command)}
  function switchTo(value:string){select(value);notify("")}
  const images=[...new Set([...props.attached,...(data?.available??[])])]
  return <section id="reel-director" aria-labelledby={heading} className="cab-panel reel-panel">
    <div className="reel-row">
      <div><h2 id={heading}>ვიდეოებისა და რილსების რეჟისორი</h2>
        <small>აქ ცალკე შეგიძლია 10-წამიანი კლიპის შეკვეთა · 9:16 · {VIDEO_10S_CREDITS} კრედიტი. კვირის პოსტებში ხანგრძლივობას ვიდეოგუნდი არჩევს. ვიდეო ავტომატურად არ გამოქვეყნდება.</small>
        {data&&!stale&&data.budget?.reserve&&data.budget.reserve.total>0&&<p role="status">
          პერიოდის ბოლომდე ილუსტრაციებისთვის {data.budget.reserve.total} კრედიტს ვინარჩუნებთ.
          {data.budget.reserve.usingCurrent&&" წინა კვირების ისტორია არ გვაქვს. დაუგეგმავი დღეები არსებული გეგმით შევაფასეთ."}
          {data.budget.availableCredits<data.budget.reserve.total+VIDEO_10S_CREDITS&&" ვიდეოს შექმნა დროებით შეჩერებულია. შეგიძლიათ შეავსოთ ბალანსი."}
        </p>}
      {data&&!stale&&<small>{data.budget?`საერთო ბალანსზე ხელმისაწვდომია ${data.budget.availableCredits} კრედიტი.`:"ბალანსი მიუწვდომელია. განაახლე სტატუსი."}</small>}
      </div>
      <button className="cab-tool" type="button" disabled={saving} onClick={()=>void request()}>სტატუსის განახლება</button>
    </div>
    {error&&<p className="cab-alert" role="alert">{error}</p>}
    {data&&<>
      {data.weekly?.map(brief=><WeeklyReferences key={brief.id+":"+images.join()} brief={brief} images={images} disabled={disabled} send={send}/>)}
      {data.items.length>0&&<div className="reel-row">
        {(data.items.length>1||!selectedItem)?<select aria-label="რილსების ისტორია" disabled={saving} value={selectedItem?.id??"new"} onChange={e=>switchTo(e.target.value)}>
          <option value="new" disabled>ახალი რილსი</option>
          {data.items.map(r=><option key={r.id} value={r.id}>{date.format(new Date(r.createdAt))} · {labels[r.state]} · {r.concept.slice(0,40)}</option>)}
        </select>:<small>{date.format(new Date(selectedItem.createdAt))} · თბილისის დრო</small>}
        {selectedItem&&<button type="button" className="cab-tool" disabled={disabled||active} onClick={()=>switchTo("new")}>ახალი რილსი</button>}
      </div>}
      {active&&(!selectedItem||!pending(selectedItem))&&<small role="status">ამ ბრენდის სხვა რილსი მზადდება. დაელოდე მის დასრულებას.</small>}
      {selectedItem&&<Result images={images} key={selectedItem.id} brand={brand} row={selectedItem} send={send} disabled={disabled} budget={stale?null:data.budget} canPay={!disabled&&!active}/>}
      <BrandStyle key={profileKey} profile={data} draft={draft} edit={value=>{edit(value);notify("")}} disabled={disabled} send={send}/>
      {message&&<p role="status">{message}</p>}
      {!selectedItem&&<NewReel source={{...props,attached:images}} seeds={data.concepts} disabled={disabled||active} send={send}
        profileKey={draft&&styleKey(draft)!==profileKey?null:profileKey}/>}
    </>}
  </section>
}

// Navigation between brands must also discard pending confirmations and local edits.
export function ReelDirector(props:Props){return <Workspace key={props.brand} {...props}/>}
