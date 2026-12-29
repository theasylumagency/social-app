import { createContext, useContext, useId, useRef, useState, type FormEvent } from "react"
import type { EditorDesk, EditorTurn } from "../../lib/brand/weekly-editor"
import { Dictation } from "../dictation"
import { MaterialReview } from "./material-review"

export type EditorCommand = "editor" | "editor-apply" | "editor-restore" | "editor-dismiss"
type Controls = {
  desk: EditorDesk
  brand: string
  disabled: boolean
  approved: boolean
  problem: string | undefined
  refresh: ()=>void
  send: (cmd:EditorCommand, fields:FormData)=>void
}
export const EditorContext = createContext<Controls | null>(null)
const stage = {plan:"კვირის გეგმა",outline:"მონახაზი",copy:"ტექსტი"}
const maxLength=3000

function Reply({turn, controls}:{turn:EditorTurn; controls:Controls}) {
  const {desk,disabled,send}=controls
  const choose=(cmd:EditorCommand)=>{
    const form=new FormData()
    form.set("turnId",turn.id)
    send(cmd,form)
  }
  const proposal=turn.action==="apply" && !turn.applied && !turn.restored && !turn.dismissed
  return <div className="rs-exchange">
    <div className="rs-customer">
      <small>შენ · {stage[turn.stage]}{turn.title?" · "+turn.title:""}</small>
      <p>{turn.question}</p>
    </div>
    {turn.status==="pending" && <p className="rs-dialogue-state">რედაქტორი ამზადებს პასუხს…</p>}
    {turn.status==="failed" && <p role="alert">პასუხი ვერ მივიღეთ. შეგიძლია შეტყობინება ხელახლა გაგზავნო.</p>}
    {turn.status==="done" && <div className="rs-director-reply">
      <strong>UNDA · კვირის რედაქტორი</strong>
      {turn.reply && <p>{turn.reply}</p>}
      {turn.decision==="strategy" && <a href="/cabinet?tab=strategy">სტრატეგიული დირექტორის გვერდზე გადასვლა</a>}
      {turn.permanent && !turn.dismissed && !turn.restored && <small>{turn.applied
        ?"ამ მითითებას მომავალ კვირებშიც გავითვალისწინებთ."
        :"მიღების შემთხვევაში ამ მითითებას მომავალ კვირებშიც გავითვალისწინებთ."}</small>}
      {!!turn.preview?.length && <details className="we-preview" open={proposal}>
        <summary>{proposal?"შემოთავაზებული ცვლილება":"შემოთავაზებული ვერსია"}</summary>
        {turn.preview.map((row,i)=><div key={i}><strong>{row.title}</strong><p>{row.text}</p></div>)}
      </details>}
      {turn.dismissed ? <small>ეს შეთავაზება აღარ მოქმედებს.</small> : turn.restored ? <small>წინა ვერსია აღდგენილია.</small> : turn.applied ? <small>ცვლილება შეტანილია.</small> : null}
      {desk.writable && proposal && <div className="rs-intake-actions">
        <button type="button" className="cab-button" disabled={disabled} onClick={()=>choose("editor-apply")}>ცვლილების მიღება</button>
        <button type="button" className="cab-tool" disabled={disabled} onClick={()=>choose("editor-dismiss")}>დავტოვოთ უცვლელად</button>
      </div>}
      {desk.writable && turn.action==="restore" && !turn.restored && <button type="button" className="cab-tool"
        disabled={disabled || desk.turns.some(t=>t.action==="apply")} onClick={()=>choose("editor-restore")}>წინა ვერსიის აღდგენა</button>}
    </div>}
  </div>
}

function Composer({controls,postKey,retry,open}:{controls:Controls;postKey?:string|undefined;retry:string;open:boolean}) {
  const {brand,send}=controls
  const disabled=controls.disabled || !open
  const id=useId()
  const input=useRef<HTMLTextAreaElement>(null)
  const [draft,edit]=useState(retry)
  const [listening,listen]=useState(false)
  const [issue,setIssue]=useState(false)
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(disabled || listening)return
    const text=input.current?.value.trim()
    if(!text || text.length>maxLength){
      setIssue(true)
      input.current?.focus()
      return
    }
    const fields=new FormData()
    fields.set("comment",text)
    if(postKey)fields.set("postKey",postKey)
    send("editor",fields)
  }
  return <form className="we-compose" onSubmit={submit}>
    <fieldset disabled={disabled}>
      <label htmlFor={id}>{postKey?"რა გაინტერესებს ან რას შეცვლიდი ამ პოსტში?":"რა გინდა ჰკითხო ან გაუზიარო კვირის რედაქტორს?"}</label>
      <textarea id={id} ref={input} rows={3} name="comment" data-dictation-inline required maxLength={maxLength}
        value={draft} onInput={e=>{edit(e.currentTarget.value);setIssue(false)}} onChange={e=>edit(e.target.value)}/>
      {(issue || draft.length>maxLength) && <p role="alert">მოგვწერე 1-დან 3 000 სიმბოლომდე.</p>}
      <div className="rs-intake-actions">
        <button type="submit" className="cab-button" disabled={disabled||listening||draft.length>maxLength}>
          {retry?"ხელახლა გაგზავნა":"გაგზავნა"}
        </button>
        <Dictation variant="study" target={input} onBusy={listen} disabled={disabled}/>
      </div>
      <small>{controls.approved?"დამტკიცებული ვერსია საუბრისას უცვლელი დარჩება."
        :"შეკითხვა გეგმას არ შეცვლის. ცვლილებას ჯერ განსახილველად მიიღებ."}</small>
      <small>ფაილიდან რედაქტორს შეგიძლია გაუზიარო შენ მიერ დადასტურებული ინფორმაცია. ორიგინალი აქ არ ინახება.</small>
      <MaterialReview brand={brand} draft={draft} edit={edit} disabled={disabled||listening}/>
    </fieldset>
  </form>
}

export function EditorDialogue({postKey,title}:{postKey?:string|undefined; title?:string|undefined}) {
  const controls=useContext(EditorContext)
  const id=useId()
  const history=(controls?.desk.turns ?? []).filter(turn=>!postKey || turn.postKey===postKey)
  const latest=history.at(-1)
  const own=history.filter(t=>t.postKey===postKey).at(-1)
  const initiallyOpen=!!own && (own.status!=="done" || own.action==="apply")
  const [open,toggle]=useState(initiallyOpen)
  const [visited,visit]=useState(initiallyOpen)
  if(!controls || (!controls.desk.writable && !history.length)) return null
  const earlier=history.slice(0,-1)
  return <section className={"rs-director we-chat"+(postKey?" we-post":"")} aria-labelledby={id+"-title"}>
    <button type="button" className="rs-talk-toggle" id={id+"-title"} aria-expanded={open}
      aria-controls={id} onClick={()=>{visit(true);toggle(!open)}}>
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="M7 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-6l-6 4zM7 9h10M7 13h6"/>
      </svg>
      {postKey?"ამ პოსტზე საუბარი":"რედაქტორთან საუბარი"}
      {!!history.length && <small aria-hidden="true">{history.length}</small>}
    </button>
    <div id={id} className="rs-thread" hidden={!open}>
      {title && <strong>{title}</strong>}
      {earlier.length>0 && <details className="sp-detail" open={earlier.some(t=>t.action==="apply")}>
        <summary>წინა მიმოწერა · {earlier.length}</summary>
        {earlier.map(turn=><Reply key={turn.id} turn={turn} controls={controls}/>)}
      </details>}
      <div aria-live="polite">{latest && <Reply turn={latest} controls={controls}/>}</div>
      {controls.problem && <div role="alert"><p>{controls.problem}</p>
        <button type="button" className="cab-tool" onClick={controls.refresh}>მდგომარეობის გადამოწმება</button></div>}
      {visited && controls.desk.writable && own?.status!=="pending" && <Composer open={open} key={own?.id ?? "first"} controls={controls} postKey={postKey}
        retry={own?.status==="failed"?own.question:""}/>}
    </div>
  </section>
}

export function EditorHead() {
  const controls=useContext(EditorContext)
  if(!controls)return null
  const {desk}=controls
  const pending=desk.turns.at(-1)?.status==="pending"
  const changes=desk.turns.some(t=>t.action==="apply")
  return <div className="we-head">
    {desk.requests.length>0 && <div className="op-need we-requests">
      <strong>რედაქტორს შენი დახმარება სჭირდება</strong>
      {desk.requests.map((request,i)=><p key={i}>{request.text}</p>)}
      <p>პასუხი შეგიძლია რედაქტორს აქვე მისწერო.</p>
    </div>}
    {pending ? <p role="status">კვირის რედაქტორი პასუხს ამზადებს…</p>
      : changes ? <p role="status">რედაქტორის შემოთავაზება მიმოწერაშია. განიხილე ცვლილება, რომ გავაგრძელოთ.</p>
      : desk.stage==="copy" && !controls.approved && !!(desk.blocked || desk.internalCount) && <p className="we-check">
        დამტკიცებამდე გუნდს საკითხები აქვს გადასამოწმებელი. შენიშვნა ან დამატებითი ინფორმაცია რედაქტორს გაუზიარე.
      </p>}
    <EditorDialogue/>
  </div>
}
