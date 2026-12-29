"use client"

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { createPortal } from "react-dom"

type Field = HTMLInputElement | HTMLTextAreaElement
type Speech = {
  lang:string; continuous:boolean; interimResults:boolean
  start():void; stop():void; abort():void
  onresult:(e:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void
  onend:()=>void
  onerror:(e:{error:string})=>void
}

const fallback = "შეგიძლია აკრიფო ტექსტი ან კლავიატურის მიკროფონი გამოიყენო."
const unavailable = "ამ ბრაუზერში ქართული კარნახი მიუწვდომელია. " + fallback
const prompt = "ხმას ბრაუზერის სერვისი ამუშავებს. გაგზავნამდე შეგიძლია ტექსტი შეასწორო."
const failed = "ხმა ვერ ამოვიცანით. სცადე ხელახლა ან აკრიფე ტექსტი."

function editable(el:Element|null): el is Field {
  if (!(el instanceof window.HTMLTextAreaElement || el instanceof window.HTMLInputElement)) return false
  if (el instanceof window.HTMLInputElement && !["text","search","email","url","tel","number","date"].includes(el.type)) return false
  if (el.readOnly || el.matches(":disabled") || el.closest("[hidden],[inert],[aria-hidden=true],[data-dictation=off],.auth-password")) return false
  if (el.inputMode==="none") return false
  const purpose = [el.name,el.id,el.autocomplete,el.getAttribute("aria-label")].join(" ")
  return !/(?:password|passphrase|passwd|secret|token|credential|one.time|verification|auth.?code|otp|pin.?code|payment|webauthn|api.?key|security.?code|credit.?card|card.?number|card.?holder|card.?expir|card.?code|expiry|exp.?date|transaction|routing.?number|account.?number|cc-|iban|cvv|cvc|(?:^|[\s_-])(?:pwd|otp|pin|code|pan|card)(?:$|[\s_-])|პაროლ|კოდი|ბარათ)/i.test(purpose)
}

function numeric(field:Field){
  return field.type==="number" || ["numeric","decimal"].includes(field.inputMode)
}
function address(field:Field) {
  return ["url","email"].includes(field.type) || ["url","email"].includes(field.inputMode) ||
    /^(?:website|email|url)$/i.test(field.name)
}
const months="იანვარ თებერვალ მარტ აპრილ მაის ივნის ივლის აგვისტო სექტემბერ ოქტომბერ ნოემბერ დეკემბერ".split(" ")
const dayNames="პირველი ორი სამი ოთხი ხუთი ექვსი შვიდი რვა ცხრა ათი თერთმეტი თორმეტი ცამეტი თოთხმეტი თხუთმეტი თექვსმეტი ჩვიდმეტი თვრამეტი ცხრამეტი ოცი ოცდაერთი ოცდაორი ოცდასამი ოცდაოთხი ოცდახუთი ოცდაექვსი ოცდაშვიდი ოცდარვა ოცდაცხრა ოცდაათი ოცდათერთმეტი".split(" ")

function spokenDate(words:string,before:string){
  const text=words.replace(/(?:\s+წ(?:ელი|ლის|ელს))?[.,]?$/,"").trim()
  if(/^\d{4}-\d{2}-\d{2}$/.test(text))return text
  const parts=/^(\d{1,2}|[ა-ჰ]+)[.\s/-]+(\d{1,2}|[ა-ჰ]+)(?:[.,\s/-]+(\d{4}))?$/.exec(text)
  if(!parts)return ""
  const day=Number(parts[1]) || dayNames.indexOf(parts[1]!) + 1
  const stem=parts[2]!.replace(/[ის]$/,"")
  const month=Number(parts[2]) || months.indexOf(stem)+1
  // An omitted year stays in the selected year. Always display it before replacing the field.
  const year=parts[3] || before.slice(0,4) || new Intl.DateTimeFormat("en",{year:"numeric",timeZone:"Asia/Tbilisi"}).format()
  return [year,String(month).padStart(2,"0"),String(day).padStart(2,"0")].join("-")
}
function normalize(field:Field,words:string,before:string){
  if(field.type==="date")return spokenDate(words,before)
  if(numeric(field))return words.replace(",",".")
  if(address(field)){
    return words.replace(/\s+წერტილი\s+/g,".").replace(/\s+ძაღლუკა\s+/g,"@").replace(/\s*([@.:/])\s*/g,"$1")
  }
  return words
}
function validPreview(field:Field,value:string){
  if(field.type==="date"){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false
  }else if(!numeric(field) || !/^\d+(?:\.\d+)?$/.test(value) || (field.inputMode==="numeric" && value.includes(".")))return false
  // Let the browser check leap days, min/max and step before offering insertion.
  const test=field.cloneNode(false) as Field
  test.value=value
  return test.value===value && test.validity.valid
}

function insert(field:Field, before:string, from:number, to:number, words:string) {
  if (!editable(field) || !field.isConnected || field.value!==before) return "ველი შეიცვალა. კარნახი გაუქმდა."
  const left=before.slice(0,from), right=before.slice(to)
  const prose=!address(field) && !numeric(field) && ["textarea","search","text"].includes(field.type) && field.inputMode!=="tel"
  const text=(prose && /\S$/.test(left) && !/^[.,!?]/.test(words)?" ":"")+words+(prose && /^[^\s.,!?]/.test(right)?" ":"")
  const next=left+text+right
  if(field.maxLength>=0 && next.length>field.maxLength) return "ტექსტი ველში არ ეტევა. ჩანაწერი უცვლელია. სცადე უფრო მოკლედ."
  // Use the native setter so React sees a real value change on the bubbling input event.
  const prototype=field instanceof window.HTMLInputElement ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(field,next)
  if(field.selectionStart!==null) field.setSelectionRange(from+text.length,from+text.length)
  field.dispatchEvent(new window.Event("input",{bubbles:true}))
  return "გაგზავნამდე გადაამოწმე ტექსტი."
}

type Props = {
  target: RefObject<Field|null>
  variant?: "discussion"|"study"
  onBusy?:(busy:boolean)=>void
  disabled?:boolean
}

export function Dictation({target,variant,onBusy,disabled}:Props) {
  const box=useRef<HTMLSpanElement>(null)
  const session=useRef<Speech|null>(null)
  const [status,setStatus]=useState("")
  const [recording,setRecording]=useState(false)
  const [stopping,setStopping]=useState(false)
  const [preview,setPreview]=useState<{before:string;words:string}|null>(null)
  const floating=!variant

  useLayoutEffect(()=>{
    const field=target.current, panel=box.current
    if(!floating || !field || !panel) return
    function place(){
      const rect=field!.getBoundingClientRect()
      const view=window.visualViewport
      const top=view?.offsetTop??0, bottom=top+(view?.height??window.innerHeight)
      const left=view?.offsetLeft??0, right=left+(view?.width??window.innerWidth)
      const width=Math.min(340,right-left-20)
      // Keep the button inside narrow columns, even when its status bubble is wider.
      const x=Math.min(right-10,field!.type==="date"?rect.left+41:rect.right-(field!.type==="number"?21:3))
      const start=Math.max(left+10,x-width)
      panel!.style.width=width+"px"
      panel!.style.left=start+"px"
      panel!.style.setProperty("--ud-shift",Math.min(0,x-start-width)+"px")
      const y=Math.min(bottom-40,Math.max(top,rect.top+Math.max(0,Math.min(5,(rect.height-38)/2))))
      panel!.style.top=y+"px"
      panel!.hidden=rect.height>0 && !session.current && (rect.bottom<=top || rect.top>=bottom)
      panel!.classList.toggle("ud-above",bottom-y<155 && y-top>120)
    }
    field.setAttribute("data-dictation-active","")
    place()
    const resize=window.ResizeObserver && new window.ResizeObserver(place)
    const moves=new window.MutationObserver(place)
    moves.observe(document.body,{childList:true,subtree:true})
    resize?.observe(field)
    window.addEventListener("resize",place)
    window.addEventListener("scroll",place,true)
    window.visualViewport?.addEventListener("resize",place)
    window.visualViewport?.addEventListener("scroll",place)
    return ()=>{
      field.removeAttribute("data-dictation-active")
      moves.disconnect()
      resize?.disconnect()
      window.removeEventListener("resize",place)
      window.removeEventListener("scroll",place,true)
      window.visualViewport?.removeEventListener("resize",place)
      window.visualViewport?.removeEventListener("scroll",place)
    }
  },[target,floating])

  function finish(message:string, abort=false){
    const active=session.current
    session.current=null
    if(abort) active?.abort()
    setPreview(null)
    setRecording(false)
    setStopping(false)
    onBusy?.(false)
    setStatus(message)
  }
  useEffect(()=>()=>{
    const active=session.current
    session.current=null
    active?.abort()
  },[])
  useEffect(()=>{
    if(!recording) return
    if(disabled){finish("კარნახი გაუქმდა.",true);return}
    const field=target.current
    function cancel(){if(session.current)finish("კარნახი გაუქმდა.",true)}
    function submit(event:Event){
      if(!session.current)return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    function escape(e:KeyboardEvent){if(e.key==="Escape")cancel()}
    function outside(e:Event){
      if(e.target!==field && !box.current?.contains(e.target as Node))cancel()
    }
    function hide(){if(document.visibilityState==="hidden")cancel()}
    const timer=window.setTimeout(cancel,stopping?8000:60000)
    document.addEventListener("keydown",escape)
    document.addEventListener("pointerdown",outside,true)
    document.addEventListener("focusin",outside,true)
    document.addEventListener("visibilitychange",hide)
    window.addEventListener("pagehide",cancel)
    field?.addEventListener("input",cancel)
    field?.form?.addEventListener("submit",submit,true)
    return ()=>{
      window.clearTimeout(timer)
      document.removeEventListener("keydown",escape)
      document.removeEventListener("pointerdown",outside,true)
      document.removeEventListener("focusin",outside,true)
      document.removeEventListener("visibilitychange",hide)
      window.removeEventListener("pagehide",cancel)
      field?.removeEventListener("input",cancel)
      field?.form?.removeEventListener("submit",submit,true)
    }
  },[recording,stopping,target,onBusy,disabled])

  function toggle(){
    const field=target.current
    if(!field || disabled)return
    try {
      if(session.current){
        if(!stopping){setStopping(true);session.current.stop()}
        return
      }
      if(!editable(field))return
      if(!floating)field.focus({preventScroll:true})
      setPreview(null)
      const w=window as Window & {SpeechRecognition?:new()=>Speech;webkitSpeechRecognition?:new()=>Speech}
      const Engine=w.SpeechRecognition??w.webkitSpeechRecognition
      if(!Engine){setStatus(unavailable);return}
      const before=field.value, from=field.selectionStart??before.length, to=field.selectionEnd??from
      const active=new Engine()
      let words=""
      active.lang="ka-GE"
      active.interimResults=false
      active.continuous=false
      active.onresult=e=>{
        if(session.current===active) words=Array.from(e.results,r=>r[0]?.transcript??"").join(" ").trim()
      }
      active.onerror=e=>{
        if(session.current!==active)return
        finish(e.error==="not-allowed" || e.error==="service-not-allowed"?"მიკროფონზე წვდომა არ გვაქვს. "+fallback:
          e.error==="language-not-supported"?unavailable:failed)
      }
      active.onend=()=>{
        if(session.current!==active)return
        session.current=null
        const date=field.type==="date"
        words=normalize(field,words,before)
        if(date || numeric(field)){
          if(validPreview(field,words)){
            finish("ამოვიცანით "+(date?words.split("-").reverse().join("."):words))
            setPreview({before,words})
          }else finish(date?"თარიღი ვერ დადასტურდა. სცადე, მაგალითად, „15 იანვარი 2027“.":"რიცხვი ვერ დადასტურდა. შეამოწმე ველის მოთხოვნები.")
        }else finish(words?insert(field,before,from,to,words):failed)
        field.focus({preventScroll:true})
      }
      session.current=active
      setStatus("")
      setRecording(true)
      onBusy?.(true)
      active.start()
    } catch { finish(failed,true) }
  }
  const label=recording?"დასრულება":variant==="discussion"?"ხმით თქმა":"ქართულად კარნახი"
  return <span ref={box} className={floating?"ud-panel":"ud-inline"} data-listening={recording}>
    <button type="button" className={variant==="discussion"?"dc-voice":variant==="study"?"cab-tool":"ud-mic"}
      title={label+" · "+prompt} aria-label={label} aria-pressed={recording} disabled={disabled}
      onPointerDown={e=>{if(floating && e.pointerType==="touch")e.preventDefault()}}
      onMouseDown={e=>e.preventDefault()} onClick={toggle}>
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
        {recording?<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>:<>
          <rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>
        </>}
      </svg>{!floating&&label}
    </button>
    <span className="ud-notice" onPointerDown={e=>{if(floating && e.pointerType==="touch")e.preventDefault()}}>
      <span role="status">{recording?stopping?"ვამუშავებთ…":"გისმენთ…":status||(!floating?prompt:"")}</span>
      {preview&&<button type="button" className="ud-dismiss" onClick={()=>{
        const field=target.current
        if(!field)return
        finish(validPreview(field,preview.words)?insert(field,preview.before,0,preview.before.length,preview.words):"გადაამოწმე მნიშვნელობა.")
        field.focus({preventScroll:true})
      }}>ჩასმა</button>}
      {(recording||floating&&status)&&<button type="button" className="ud-dismiss" onClick={()=>{
        finish("",true);target.current?.focus({preventScroll:true})
      }}>{recording?"გაუქმება":"დახურვა"}</button>}
    </span>
  </span>
}

// A single microphone follows focus, including fields added after hydration.
// Place its tab stop adjacent to the field, outside any wrapping label.
export function FieldDictation(){
  const [slot,setSlot]=useState<{host:HTMLElement;target:{current:Field}}|null>(null)
  useEffect(()=>{
    let current:Field|null=null, host:HTMLElement|undefined, mounted=true
    const observer=new window.MutationObserver(()=>{
      if(current && (!current.isConnected || !host?.isConnected || !editable(current) || current.hasAttribute("data-dictation-inline"))) clear()
    })
    function clear(){
      observer.disconnect()
      host?.remove()
      host=undefined
      current=null
      setSlot(null)
    }
    function focus(){
      if(!mounted)return
      const field=document.activeElement
      if(host?.contains(field))return
      if(field===current && current && editable(current))return
      clear()
      if(!editable(field) || field.hasAttribute("data-dictation-inline"))return
      current=field
      host=document.createElement("span")
      host.style.display="contents"
      const anchor=field.closest("label")??field
      anchor.after(host)
      setSlot({host,target:{current:field}})
      observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["type","readonly","disabled","inert","hidden","aria-hidden","autocomplete","name","id","aria-label","inputmode","data-dictation","data-dictation-inline"]})
    }
    function blur(){queueMicrotask(focus)}
    document.addEventListener("focusin",focus)
    document.addEventListener("focusout",blur)
    focus()
    return ()=>{
      mounted=false
      document.removeEventListener("focusin",focus)
      document.removeEventListener("focusout",blur)
      observer.disconnect()
      host?.remove()
    }
  },[])
  return slot?createPortal(<Dictation target={slot.target}/>,slot.host):null
}
