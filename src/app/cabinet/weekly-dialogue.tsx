import { createContext, useContext, useId, useRef, useState, type FormEvent } from "react"
import type { EditorDesk, EditorTurn } from "../../lib/brand/weekly-editor"
import { Dictation } from "../dictation"
import { MaterialReview } from "./material-review"

export type EditorCommand = "produce" | "reopen" | "editor" | "editor-apply" | "editor-restore" | "editor-dismiss" | "editor-material" | "editor-recheck"
type Controls = {
  desk: EditorDesk
  prefix: string
  brand: string
  disabled: boolean
  approved: boolean
  problem: string | undefined
  sendingPhoto: string | undefined
  failedPhoto: string | undefined
  ordering?: "produce" | "reopen" | undefined
  orderError?: string | undefined
  sendingTexts: boolean
  failedTexts: boolean
  sendingRecheck: boolean
  failedRecheck: boolean
  refresh: ()=>void
  send: (cmd:EditorCommand, fields:FormData)=>void
}
export const EditorContext = createContext<Controls | null>(null)
const stage = {plan:"კვირის გეგმა",outline:"ჩანაფიქრი",copy:"მონახაზი"}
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
    {!turn.team && <div className="rs-customer">
      <small>შენ · {stage[turn.stage]}{turn.title?" · "+turn.title:""}</small>
      <p>{turn.question}</p>
    </div>}
    {turn.status==="pending" && <p className="rs-dialogue-state">{turn.team?"გუნდი პოსტებს ამოწმებს…":"რედაქტორი ამზადებს პასუხს…"}</p>}
    {turn.status==="failed" && <p role="alert">{turn.team?"გადამოწმება ვერ დასრულდა.":"პასუხი ვერ მივიღეთ. შეგიძლია შეტყობინება ხელახლა გაგზავნო."}</p>}
    {turn.status==="done" && <div className="rs-director-reply">
      <strong>UNDA · {turn.team?"გუნდის გადამოწმება":"პასუხისმგებელი რედაქტორი"}</strong>
      {turn.reply && <p>{turn.reply}</p>}
      {turn.material && <MaterialSources turn={turn}/>}
      {turn.decision==="strategy" && <a href="/cabinet?tab=strategy">სტრატეგიული დირექტორის გვერდზე გადასვლა</a>}
      {turn.permanent && !turn.dismissed && !turn.restored && <small>{turn.applied
        ?"ამ მითითებას მომავალ კვირებშიც გავითვალისწინებთ."
        :"მიღების შემთხვევაში ამ მითითებას მომავალ კვირებშიც გავითვალისწინებთ."}</small>}
      {!!turn.preview?.length && <details className="we-preview" open={proposal}>
        <summary>{turn.team?"გადამოწმების შედეგი":proposal?"შემოთავაზებული ცვლილება":"შემოთავაზებული ვერსია"}</summary>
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

function Composer({controls,postKey,answerIndex,retry,open}:{controls:Controls;postKey?:string|undefined;answerIndex?:number|undefined;retry:string;open:boolean}) {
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
    if(answerIndex!==undefined)fields.set("answerIndex",String(answerIndex))
    send("editor",fields)
  }
  return <form className="we-compose" onSubmit={submit}>
    <fieldset disabled={disabled}>
      <label htmlFor={id}>{answerIndex!==undefined?"შენი პასუხი რედაქტორს":postKey?"რა გაინტერესებს ან რას შეცვლიდი ამ პოსტში?":"რა გინდა ჰკითხო ან გაუზიარო პასუხისმგებელ რედაქტორს?"}</label>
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

export function EditorDialogue({postKey,title,answerIndex}:{postKey?:string|undefined; title?:string|undefined;answerIndex?:number}) {
  const controls=useContext(EditorContext)
  const id=useId()
  const history=(controls?.desk.turns ?? []).filter(turn=>!postKey || turn.postKey===postKey || turn.material?.postKeys.includes(postKey))
  const own=history.findLast(t=>!t.team && !t.material && t.postKey===postKey)
  const question=postKey && controls?.desk.recheck?.unresolved.find(issue=>issue.key===postKey)?.question
  const answering=answerIndex!==undefined
  const initiallyOpen=!answering && !!own && (own.status!=="done" || own.action==="apply")
  const [open,toggle]=useState(initiallyOpen)
  const [visited,visit]=useState(initiallyOpen)
  if(!controls || (!controls.desk.writable && !history.length)) return null
  // The same thread can have several question cards. Only mount its
  // conversation in a card when the owner opens that question.
  const visible=answering&&!open?[]:history
  const latest=visible.at(-1)
  const earlier=visible.slice(0,-1)
  return <section id={postKey||answering?undefined:controls.prefix+"-chat"} className={"rs-director we-chat"+(postKey?" we-post":"")} aria-labelledby={id+"-title"}>
    <button type="button" className={answering?"cab-tool":"rs-talk-toggle"} id={id+"-title"} aria-expanded={open}
      aria-controls={id} onClick={()=>{visit(true);toggle(!open)}}>
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="M7 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-6l-6 4zM7 9h10M7 13h6"/>
      </svg>
      {answering||question?"რედაქტორისთვის პასუხის მიწერა":postKey?"ამ პოსტზე საუბარი":"რედაქტორთან საუბარი"}
      {!answering && !!history.length && <small aria-hidden="true">{history.length}</small>}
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
      {visited && controls.desk.writable && own?.status!=="pending" && <Composer open={open} key={own?.id ?? "first"} controls={controls} postKey={postKey} answerIndex={answerIndex}
        retry={!answering && own?.status==="failed"?own.question:""}/>}
    </div>
  </section>
}

type Request=EditorDesk["requests"][number]
type PhotoRequest=NonNullable<Request["photo"]>
type PhotoMode=NonNullable<EditorTurn["material"]>["mode"]

function requestId(prefix:string,index:number) {return prefix+"-request-"+index}

export function visit(id:string,chat=false){
  const section=document.getElementById(id)
  if(!section)return
  const toggle=chat ? section.querySelector<HTMLButtonElement>(".rs-talk-toggle") : null
  if(toggle?.getAttribute("aria-expanded")==="false")toggle.click()
  const target=toggle ?? section
  target.focus({preventScroll:true})
  const anchor=chat ? section.querySelector(".op-need") ?? target : target
  anchor.scrollIntoView?.({block:"start"})
}

function SourcesIcon(){
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
    <rect x="2.5" y="4" width="19" height="16" rx="3"/><circle cx="8" cy="9" r="1.5"/>
    <path d="m3 17 5-4 3.5 3 5-6 5 6"/>
  </svg>
}

function MaterialSources({turn}:{turn:EditorTurn}){
  const sources=turn.material?.sources ?? []
  const thumbs=(turn.material?.thumbnails ?? []).filter(url=>url.startsWith("/cabinet/brand?"))
  if(!sources.length && !thumbs.length)return null
  return <div className="we-sources">
    {sources.length>0 && <strong>ვებგვერდიდან შერჩეული მასალა</strong>}
    {sources.map((source,i)=>{
      try{
        const url=new URL(source.page)
        if(!["http:","https:"].includes(url.protocol) || url.username || url.password)return null
        return <a href={url.href} key={i} target="_blank" rel="noopener noreferrer">{source.label || url.hostname} ↗</a>
      }catch{return null}
    })}
    {thumbs.map((url,i)=><a key={url} href={url} target="_blank" rel="noopener noreferrer">ატვირთული ფოტო {i+1} ↗</a>)}
  </div>
}

// A card links back to the one shared request so two placements can never
// collect conflicting consents for the same photos.
export function RequestMarker({postKey}:{postKey:string}){
  const editor=useContext(EditorContext)
  if(!editor)return null
  return <>{editor.desk.requests.map((request,index)=>{
    if(request.teamMaterial || !request.postKeys.includes(postKey))return null
    const anchor=requestId(editor.prefix,index)
    const answer=request.photo?.turnId && editor.desk.turns.find(turn=>turn.id===request.photo?.turnId)
    const label=answer ? answer.status==="pending"?"ფოტოებზე პასუხი მზადდება":"ფოტოები და რედაქტორის პასუხი"
      : request.photo && request.teamMaterial===undefined?"ფოტოების არჩევა":"რედაქტორის შეკითხვა"
    return <button key={anchor} type="button" className="we-marker" aria-controls={anchor} onClick={()=>visit(anchor)}>
      {request.photo && <SourcesIcon/>}
      {label}{request.postKeys.length>1?" · საერთო მასალა":""} ↑
    </button>
  })}</>
}

function Upload({disabled,send}:{disabled:boolean;send:(files:File[])=>void}){
  const [files,select]=useState<File[]>([])
  const [rights,allow]=useState(false)
  const [analysis,consent]=useState(false)
  const total=files.reduce((n,f)=>n+f.size,0)
  const issue=files.length>6?"აირჩიე მაქსიმუმ 6 ფოტო.":total>8*1024*1024?"ფოტოების ჯამური ზომა 8 მბ-ს აღემატება.":
    files.some(f=>!f.size || !["image/png","image/jpeg","image/webp"].includes(f.type))?"აირჩიე JPG, PNG ან WebP ფორმატის ფოტოები.":""
  const ready=!!files.length&&!issue&&rights&&analysis&&!disabled
  return <fieldset className="we-upload" disabled={disabled}>
    <label>აირჩიე ფოტოები
      <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={e=>{
        select(Array.from(e.target.files ?? []))
        allow(false);consent(false)
      }}/>
    </label>
    <small>JPG, PNG ან WebP · მაქსიმუმ 6 ფოტო, ჯამში 8 მბ.</small>
    {issue && <p role="alert">{issue}</p>}
    {files.length>0 && !issue && <>
      <p>{files.map(f=>f.name).join(" · ")}</p>
      <label><input type="checkbox" checked={rights} onChange={e=>allow(e.target.checked)}/>
        ვადასტურებ, რომ მაქვს ფოტოების გამოყენების უფლება და UNDA-ს ნებას ვაძლევ, ისინი დახურულად შეინახოს და მითითებული პოსტების მოსამზადებლად გამოიყენოს.</label>
      <label><input type="checkbox" checked={analysis} onChange={e=>consent(e.target.checked)}/>
        თანახმა ვარ, UNDA-მ ანალიზისთვის ფოტოების შემცირებული ასლები OpenAI-ს გადასცეს.</label>
      <button type="button" className="cab-button" disabled={!ready} onClick={()=>{if(ready)send(files)}}>ფოტოების გაგზავნა</button>
      <small>ამით გამოქვეყნების უფლებას არ გასცემ.</small>
    </>}
  </fieldset>
}

function PhotoChoices({photo,controls}:{photo:PhotoRequest;controls:Controls}){
  const [upload,select]=useState(false)
  const uploadID=useId()
  function choose(mode:PhotoMode,files?:File[]){
    if(controls.disabled)return
    const fields=new FormData()
    fields.set("requestId",photo.id)
    fields.set("mode",mode)
    if(mode==="upload"){
      if(!files?.length)return
      fields.set("rights","yes")
      fields.set("analysis","yes")
      for(const file of files)fields.append("photo",file)
    }
    controls.send("editor-material",fields)
  }
  return <>
    <div className="we-choices">
      <button type="button" className="cab-tool" aria-expanded={upload} aria-controls={uploadID}
        disabled={controls.disabled} onClick={()=>select(!upload)}><SourcesIcon/>ფოტოებს ავტვირთავ</button>
      {photo.website && <button type="button" className="cab-tool" disabled={controls.disabled} onClick={()=>choose("website")}>
        მოძებნეთ ჩემს ვებგვერდზე
      </button>}
      {photo.illustration && <button type="button" className="cab-tool" disabled={controls.disabled} onClick={()=>choose("illustration")}>
        შემომთავაზეთ ილუსტრაცია
      </button>}
      <button type="button" className="cab-tool" disabled={controls.disabled} onClick={()=>choose("unavailable")}>ფოტოები არ მაქვს</button>
    </div>
    <div id={uploadID} hidden={!upload}>
      {upload && <Upload disabled={controls.disabled} send={files=>choose("upload",files)}/>}
    </div>
    {!upload && <small>რედაქტორი ჯერ ვარიანტს შემოგთავაზებს. ვიზუალი ავტომატურად არ შეიქმნება.</small>}
  </>
}

function OwnerRequest({request,index,controls}:{request:Request;index:number;controls:Controls}){
  const {photo}=request
  const {desk,prefix}=controls
  const turn=photo && [...desk.turns].reverse().find(t=>t.id===photo.turnId || t.material?.requestId===photo.id)
  const done=turn?.status==="done"
  const controlsOpen=desk.writable && !controls.approved && !desk.turns.some(t=>t.action==="apply")
  const title=request.text.split("\n")[0]
  const heading=photo && request.teamMaterial===undefined ? (request.postKeys.length>1?"საერთო ფოტოები პოსტებისთვის":"ფოტოები პოსტისთვის") : "რედაქტორის შეკითხვა"
  const choose=photo && controlsOpen && <PhotoChoices photo={photo} controls={controls} key={turn?.id ?? "initial"}/>
  return <section id={requestId(prefix,index)} className={"we-requests"+(done?" we-answered":"")} tabIndex={-1}>
    {(!request.teamMaterial || done) && <strong>{done?"რედაქტორის პასუხი":heading}</strong>}
    <p>{turn && title!==request.text?title:!done?request.text:turn.title}</p>
    {turn && turn.status!=="failed" && <small>შენი პასუხი · {turn.question}</small>}
    {turn?.status==="pending" && <p role="status">{turn.material?.mode==="website"?"რედაქტორი ვებგვერდს ამოწმებს…":"რედაქტორი პასუხს ამზადებს…"}</p>}
    {turn?.status==="failed" && <p role="alert">ამჯერად პასუხი ვერ მივიღეთ. შეგიძლია ისევ აირჩიო, როგორ გავაგრძელოთ.</p>}
    {done && <div className="we-answer" aria-live="polite">
      <p>{turn.reply}</p>
      <MaterialSources turn={turn}/>
      {turn.action==="apply" && <button type="button" className="cab-tool" onClick={()=>visit(prefix+"-chat",true)}>შემოთავაზების განხილვა</button>}
    </div>}
    {photo && controls.sendingPhoto===photo.id && <p role="status">მასალის შესახებ პასუხი იგზავნება…</p>}
    {controls.problem && photo && (controls.failedPhoto===photo.id || turn?.status==="pending") && <div role="alert">{controls.problem}
      <button type="button" className="cab-tool" onClick={controls.refresh}>მდგომარეობის გადამოწმება</button></div>}
    {turn?.status!=="pending" && (done && choose ? <details><summary>სხვა ვარიანტის არჩევა</summary>{choose}</details> : choose)}
    {desk.writable && !photo && !request.teamMaterial && <EditorDialogue postKey={request.postKeys.length===1?request.postKeys[0]:undefined} answerIndex={index}/>}
  </section>
}

// Keep optional material choices together after the drafts. Keep the server's
// original request indices, including when one choice covers several posts.
export function TeamMaterials(){
  const controls=useContext(EditorContext)
  if(!controls)return null
  const {desk}=controls
  const optional=desk.requests.flatMap((request,index)=>request.teamMaterial?[{request,index}]:[])
  if(!optional.length)return null
  const active=optional.some(({request:{photo}})=>photo && (photo.turnId ||
    controls.sendingPhoto===photo.id || controls.failedPhoto===photo.id ||
    desk.turns.some(turn=>turn.material?.requestId===photo.id)))
  return <details className="we-preview we-materials" open={active}>
    <summary>ვიზუალის ვარიანტები</summary>
    {optional.map(({request,index})=><OwnerRequest key={request.photo?.id ?? index} request={request} index={index} controls={controls}/>)}
  </details>
}

export function EditorHead() {
  const controls=useContext(EditorContext)
  if(!controls)return null
  const {desk}=controls
  const pending=desk.turns.at(-1)?.status==="pending"
  const changes=desk.turns.some(t=>t.action==="apply")
  return <div className="we-head">
    {desk.requests.map((request,i)=>!request.teamMaterial && <OwnerRequest key={request.photo?.id ?? JSON.stringify([request.postKeys,request.text])} request={request} index={i} controls={controls}/>)}
    {pending ? !desk.turns.at(-1)?.material && !desk.turns.at(-1)?.team && <p role="status">პასუხისმგებელი რედაქტორი პასუხს ამზადებს…</p>
      : changes && <p role="status">რედაქტორის შემოთავაზება მიმოწერაშია. განიხილე ცვლილება, რომ გავაგრძელოთ.</p>}
    <EditorDialogue/>
  </div>
}

export function EditorFooter(){
  const controls=useContext(EditorContext)
  if(!controls)return null
  const {desk,prefix}=controls
  const {texts,recheck,order}=desk
  const pending=desk.turns.at(-1)?.status==="pending"
  const review=desk.turns.some(t=>t.action==="apply")
  const unanswered=desk.requests.findIndex(r=>!r.teamMaterial && !r.photo?.turnId)
  const target=unanswered>=0 ? unanswered : desk.requests.findIndex(r=>!r.teamMaterial)
  const teamMaterials=new Set(desk.requests.flatMap(r=>r.teamMaterial?r.postKeys:[]))
  const waiting=Math.max(0,(texts?.waiting??0)-teamMaterials.size)
  const holds=Object.entries(texts?.holds??{}).filter(([key])=>!recheck?.keys.includes(key) && !desk.weekDecision?.keys.includes(key)).map(([,hold])=>hold)
  const team=holds.filter(code=>code!=="brand" && code!=="proposal").length
  const proposals=holds.filter(code=>code==="proposal").length
  const needsPhoto=unanswered>=0 && !!desk.requests[unanswered]?.photo
  if(order && (order.state!=="quote" || !order.blocked.length))return null
  return <div className="we-next">
    {texts && <p aria-live="polite">
      {!order && <strong>{texts.approved===texts.total && texts.total>0?"ყველა ტექსტი დამტკიცებულია":"დამტკიცებული ტექსტები · "+texts.approved+" / "+texts.total}</strong>}
      {!!team && <span>{team} პოსტს გუნდის გადამოწმება სჭირდება. ამ პოსტებზე შენგან პასუხს არ ველოდებით.</span>}
      {recheck && <span>{recheck.state==="pending"?"გუნდი პოსტებს ამოწმებს…"
        :recheck.state==="available"?recheck.keys.length+" პოსტი გადასამოწმებელია."
        :recheck.unresolved.some(r=>r.question)?"რედაქტორს შენთან შეკითხვა აქვს."
        :recheck.failed.length || recheck.state==="failed"?"გადამოწმება ბოლომდე ვერ მოხერხდა."
        :recheck.unresolved.length?recheck.unresolved.length+" პოსტი ისევ დასაზუსტებელია."
        :"გადამოწმება დასრულდა."}</span>}
      {!!proposals && <span>{proposals} პოსტზე რედაქტორი შენს გადაწყვეტილებას ელოდება. შეგიძლია მიიღო ცვლილება ან დატოვო არსებული ვერსია.</span>}
      {!!waiting && !proposals && <span>{waiting} პოსტისთვის ვიზუალური მასალა დასაზუსტებელია.</span>}
    </p>}
    {controls.sendingTexts && <p role="status">ტექსტების დამტკიცება ინახება…</p>}
    {controls.failedTexts && <div role="alert">{controls.problem}
      <button type="button" className="cab-tool" onClick={controls.refresh}>მდგომარეობის გადამოწმება</button></div>}
    {pending ? !desk.turns.at(-1)?.team && <p role="status">რედაქტორი პასუხს ამზადებს…</p>
      : review ? !proposals && <p>ცვლილების შესახებ გადაწყვეტილებას რედაქტორი შენგან ელოდება.</p>
      : !team && !recheck && !desk.weekDecision && !!(desk.blocked || desk.internalCount) && !texts?.available && <p>გამოქვეყნებამდე გუნდს დარჩენილი საკითხების გადამოწმება სჭირდება.</p>}
    <div className="we-choices">
      {recheck && <button type="button" className="cab-tool" aria-controls={prefix+"-recheck"} onClick={()=>visit(prefix+"-recheck")}>
        {recheck.unresolved.some(r=>r.question)?"რედაქტორის შეკითხვის ნახვა ↑":recheck.canStart?"გადასამოწმებელი პოსტების ნახვა ↑":"გუნდის შეფასების ნახვა ↑"}
      </button>}
      {target>=0 && !proposals && <button type="button" className="cab-tool" onClick={()=>visit(requestId(prefix,target))}>
        {needsPhoto && <SourcesIcon/>}
        {unanswered<0?"ფოტოების შესახებ პასუხის ნახვა ↑":needsPhoto?"ფოტოების შესახებ პასუხის გაცემა ↑":"რედაქტორისთვის პასუხის მიწერა ↑"}
      </button>}
      {!order && (desk.writable || desk.turns.length>0) && <button type="button" className="cab-tool" onClick={()=>visit(prefix+"-chat",true)}>
        {review?"ცვლილების განხილვა ↑":"კვირის მიმოწერა ↑"}
      </button>}
    </div>
  </div>
}
