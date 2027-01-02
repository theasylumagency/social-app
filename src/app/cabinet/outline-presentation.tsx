import { displayDate, weekLabel } from "../../application/dashboard/model"
import { SOCIAL_CHANNEL_NAMES, isSocialChannel } from "../../core/domain/operating-policy"
import type { PostFormat } from "../../blueprints/social/weekly-planning/posts"
import type { OutlineDocument } from "../../lib/brand/outline-document"
import type { EditorDesk } from "../../lib/brand/weekly-editor"
import type { StudioSnapshot } from "../../lib/brand/studio-model"
import { useContext } from "react"
import { EditorContext, EditorDialogue, EditorHead, EditorFooter, RequestMarker, visit } from "./weekly-dialogue"
import { OrderLink, OrderMedia, WeeklyOrder } from "./weekly-order"
import { PresentationCover } from "./presentation"

type Item = OutlineDocument["items"][number]
const formats: Record<PostFormat,string> = {
  text:"ტექსტური პოსტი", image:"პოსტი სურათით", carousel:"კარუსელი",
  reel:"Reel", video:"ვიდეოპოსტი", story:"Story", video_story:"ვიდეო Story",
}
const channelName = (channel:string) => isSocialChannel(channel) ? SOCIAL_CHANNEL_NAMES[channel] : channel
const formatName = (format:string) => Object.hasOwn(formats,format) ? formats[format as PostFormat] : format
const unique = (rows:string[] = []) => [...new Set(rows.map(row=>row.trim()).filter(Boolean))]

function SceneDetails({scenes}:{scenes:string[]|undefined}) {
  if (!scenes?.length) return null
  return <details className="op-copy-detail">
    <summary>{scenes.length===1?"კადრის აღწერა":"კადრების თანმიმდევრობა · "+scenes.length}</summary>
    <ol>{scenes.map((scene,i)=><li key={i}>
      {scenes.length>1 && <span>კადრი {i+1}</span>}
      <p>{scene}</p>
    </li>)}</ol>
  </details>
}

function Placement({item}: {item:Item}) {
  const other = unique(item.sharedWith).filter(c=>c!==item.channel).map(channelName)
  const needs = useContext(EditorContext) ? [] : unique(item.needs)
  return <article className="op-post">
    <div className="op-meta">
      <strong>{channelName(item.channel)}</strong>
      <span>{formatName(item.format)}</span>
    </div>
    <h4>{item.title}</h4>
    {item.why && <p>{item.why}</p>}
    {other.length>0 && <div className="op-shared">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="M14 7h3a5 5 0 0 1 0 10h-3M10 7H7a5 5 0 0 0 0 10h3M7 12h10"/>
      </svg>
      <span>საერთო მასალა · {other.join(", ")}</span>
    </div>}
    {needs.length>0 && <div className="op-need">
      <strong>რა გვჭირდება შენგან</strong>
      {needs.map(text=><p key={text}>{text}</p>)}
    </div>}
    {(item.visual || item.signal) && <details className="op-detail">
      <summary>{item.visual ? item.signal ? "ვიზუალი და შედეგის შეფასება" : "ვიზუალური ჩანაფიქრი" : "რას დავაკვირდებით"}</summary>
      <dl className="ps-rows">
        {item.visual && <div><dt>ვიზუალური ჩანაფიქრი</dt><dd>{item.visual}</dd></div>}
        {item.signal && <div><dt>რას დავაკვირდებით</dt><dd>{item.signal}</dd></div>}
      </dl>
    </details>}
    <SceneDetails scenes={item.scenes}/>
    {item.postKey && <RequestMarker postKey={item.postKey}/>}
    {item.postKey && <EditorDialogue postKey={item.postKey} title={item.title}/>}
  </article>
}

function Decisions({doc}: {doc:OutlineDocument}) {
  const goal = doc.lead && doc.goal && doc.goal!==doc.lead ? doc.goal : ""
  const editor = unique([doc.editor?.result ?? "",doc.editor?.comparison ?? ""]).filter(row=>row!==doc.lead)
  const channels = doc.channels.filter(c=>c.reason)
  if (!goal && !editor.length && !channels.length && doc.ideas===undefined) return null
  return <details className="ps-more op-decisions">
    <summary>როგორ მიიღეს გუნდებმა გადაწყვეტილებები</summary>
    <dl className="ps-rows">
      {goal && <div><dt>კვირის მიზანი</dt><dd>{goal}</dd></div>}
      {doc.ideas!==undefined && <div><dt>კრეატიული დირექტორი</dt><dd>შემოთავაზებული იდეები · {doc.ideas}</dd></div>}
      {channels.map(c=><div key={c.channel}><dt>{channelName(c.channel)} · {c.count} პოსტი</dt><dd>{c.reason}</dd></div>)}
      {editor.length>0 && <div><dt>პასუხისმგებელი რედაქტორი</dt><dd>{editor.map(text=><p key={text}>{text}</p>)}</dd></div>}
    </dl>
  </details>
}

/** Viewing the schedule is separate from requesting or accepting an edit. */
export function OutlinePresentation({document:doc}:{document:OutlineDocument}) {
  const days = new Map<string,Item[]>()
  for (const item of doc.items) {
    if (!days.has(item.date)) days.set(item.date,[])
    days.get(item.date)!.push(item)
  }
  const review = unique([doc.editor?.unresolved ?? "", ...(doc.review ?? [])])
  return <div className="ps-studio op-studio" lang="ka">
    <PresentationCover byline="პასუხისმგებელი რედაქტორი">
      <div className="ps-meta"><span>{doc.brand}</span><span>{weekLabel(doc.week)}</span></div>
      <h3>{doc.items.length ? doc.items.length+" პოსტის ჩანაფიქრი" : "ამ კვირაში პოსტები დაგეგმილი არ არის"}</h3>
      {(doc.lead || doc.goal) && <p className="ps-lead">{doc.lead || doc.goal}</p>}
      {!!doc.channels.length && <div className="op-counts">
        {doc.channels.map(c=><span key={c.channel}>{channelName(c.channel)} <strong>{c.count}</strong></span>)}
      </div>}
    </PresentationCover>
    <EditorHead/>
    {days.size>0 && <div className="op-calendar">
      {[...days.keys()].sort().map(date=><section className="op-day" key={date} aria-label={displayDate(date)}>
        <time dateTime={date}>{displayDate(date)}</time>
        <div className="op-slots">
          {days.get(date)!.map((item,i)=><Placement key={item.channel+"/"+(item.postKey ?? i)} item={item}/>)}
        </div>
      </section>)}
    </div>}
    {doc.editor?.additional && <div className="op-need">
      <strong>დამატებითი დავალება</strong>
      <p>{doc.editor.additional}</p>
      <p>ამ დავალების შესრულებამდე სხვა პოსტების მომზადება შეიძლება.</p>
    </div>}
    {review.length>0 && <div className="op-need">
      <strong>დასაზუსტებელია</strong>
      {review.map(text=><p key={text}>{text}</p>)}
    </div>}
    <Decisions doc={doc}/>
    <p className="op-notice">ტექსტები ჯერ არ დაგვიწერია. ამ ეტაპზე არაფერი გამოქვეყნდება.</p>
  </div>
}

type ReadyPosts=NonNullable<StudioSnapshot["posts"]>
type WrittenItem=ReadyPosts["items"][number]

const postId=(prefix:string,item:WrittenItem)=>prefix+"-post-"+item.postKey+"-"+item.channel

// Use the stable post key, not its position in the calendar or its title.
function TeamReview({items}:{items:WrittenItem[]}) {
  const controls=useContext(EditorContext)
  const check=controls?.desk.recheck
  if(!controls || controls.approved || !check)return null
  const {prefix,desk,disabled,send,problem}=controls
  const {state,keys,resolved,unresolved,failed,canStart}=check
  const rows=items.filter(row=>row.postKey && keys.includes(row.postKey)).sort((a,b)=>a.date.localeCompare(b.date))
  const pending=state==="pending"
  const complete=state==="done" && !unresolved.length && !failed.length
  const error=problem && (pending || controls.failedRecheck)
  const title=controls.sendingRecheck?"დავალება იგზავნება…"
    :error?"გადამოწმების სტატუსი დასაზუსტებელია"
    :state==="available"?keys.length+" პოსტი გადასამოწმებელია"
    :pending?"გუნდი ამოწმებს "+keys.length+" პოსტს…"
    :resolved.length?"გუნდმა გადაამოწმა და განაახლა "+resolved.length+" პოსტის ტექსტი"
    :failed.length || state==="failed"?"გადამოწმება ვერ დასრულდა":"რედაქტორის შენიშვნები"
  return <section id={prefix+"-recheck"} tabIndex={-1} className={"we-recheck we-requests"+(complete?" we-answered":"")}>
    <strong role="status">{title}</strong>
    {error && <div role="alert">{error} <button type="button" className="cab-tool" onClick={controls.refresh}>მდგომარეობის გადამოწმება</button></div>}
    {pending && !error && <p>შედეგი აქ გამოჩნდება. გვერდი ავტომატურად განახლდება.</p>}
    {state==="available" && canStart && <p>რედაქტორი მხოლოდ ამ პოსტებს დაუბრუნებს არხების სპეციალისტებს. დანარჩენი ტექსტები უცვლელი დარჩება.</p>}
    {!!resolved.length && desk.turns.some(turn=>turn.team && turn.action==="restore") &&
      <p>წინა ვერსიის აღდგენა შეგიძლია პასუხისმგებელ რედაქტორთან მიმოწერიდან.</p>}
    {!!unresolved.length && <p>{unresolved.some(issue=>issue.question)
      ?"რედაქტორის შეკითხვას შესაბამის პოსტთან უპასუხე."
      :"დასაზუსტებელი პოსტები უცვლელი დარჩა. მიზეზს თითოეულ პოსტთან ნახავ."}</p>}
    <ul>{rows.map(row=>{
      const key=row.postKey!
      const issue=unresolved.find(r=>r.key===key)
      const status=resolved.includes(key)?"განახლებულია":issue?issue.question || "დასაზუსტებელია"
        :failed.includes(key)||state==="failed"?"ვერ შემოწმდა":null
      const id=postId(prefix,row)
      return <li key={id}>
        <button type="button" aria-controls={id} onClick={()=>visit(id,!!issue?.question)}>
          {displayDate(row.date)} · {channelName(row.channel)} · {row.title} ↓
        </button>
        {status && <span className={issue?.question?"we-question":undefined}>{status}</span>}
      </li>
    })}</ul>
    {desk.writable && canStart && !pending && !error && !desk.turns.some(t=>t.action==="apply") &&
      <button type="button" className="cab-button" disabled={disabled} onClick={()=>send("editor-recheck",new FormData())}>
        {state==="available"?"გუნდს გადავამოწმებინოთ":resolved.length?"დარჩენილი პოსტები ხელახლა გადავამოწმებინოთ":"ხელახლა გადავამოწმებინოთ"}
      </button>}
  </section>
}

// The newest request may concern a different post. The server drops
// comparisons on stale versions, including reverts and rewrites.
function comparedTurn(desk:EditorDesk|undefined,key:string){
  return desk?.turns.findLast(t=>t.team && t.applied && !t.restored && t.status==="done" &&
    t.teamCheck && (t.teamCheck.resolved.includes(key) || t.teamCarried?.includes(key)) && t.teamBefore?.[key])
}

function CopyChanges({item}:{item:WrittenItem}) {
  const desk=useContext(EditorContext)?.desk
  const key=item.postKey
  if(!key || desk?.texts?.holds?.[key])return null
  const turn=comparedTurn(desk,key)
  const before=turn?.teamBefore?.[key]?.variants.find(v=>v.channel===item.channel)
  if(!before)return null
  const changes:{label:string;previous:string}[]=[]
  const compare=(label:string,previous="",current="")=>{
    if(previous!==current)changes.push({label:current?label:label+" · ამოღებულია",previous:previous || "არ იყო"})
  }
  compare("პოსტის ტექსტი",before.caption,item.caption ?? item.copy)
  const frames=item.frames ?? []
  for(let i=0;i<Math.max(before.frames.length,frames.length);i++){
    compare("ბარათი "+(i+1)+" · სათაური",before.frames[i]?.heading,frames[i]?.heading)
    compare("ბარათი "+(i+1)+" · ტექსტი",before.frames[i]?.body,frames[i]?.body)
  }
  compare("სცენარი",before.script,item.script)
  const lines=item.onScreenText ?? []
  for(let i=0;i<Math.max(before.onScreenText.length,lines.length);i++)
    compare("წარწერა "+(i+1),before.onScreenText[i],lines[i])
  if(!changes.length)return null
  return <details className="we-changes">
    <summary>რა შეიცვალა?</summary>
    <p>ზემოთ განახლებული ვერსიაა. აქ მხოლოდ შეცვლილი ნაწილების წინა ტექსტს ხედავ.</p>
    <dl>{changes.map(change=><div key={change.label}>
      <dt>{change.label}</dt><dd>{change.previous}</dd>
    </div>)}</dl>
  </details>
}

function WrittenPost({item}:{item:WrittenItem}) {
  const controls=useContext(EditorContext)
  const texts=controls?.desk.texts
  const order=controls?.desk.order
  const move=order?.state==="quote" && order.moves.find(row=>row.postKey===item.postKey)
  const check=item.postKey && controls?.desk.recheck?.keys.includes(item.postKey) ? controls.desk.recheck : undefined
  const issue=check?.unresolved.find(row=>row.key===item.postKey)
  const weekHold=item.postKey && controls?.desk.weekDecision?.keys.includes(item.postKey)
  const phase=weekHold?"კვირის გეგმა დასაზუსტებელია":issue?.question?"რედაქტორი შენს პასუხს ელოდება":issue?"დასაზუსტებელია"
    :check?.state==="pending"?"გუნდი ამოწმებს"
    :check?.state==="failed" || check?.failed.includes(item.postKey!)?"გადამოწმება ვერ დასრულდა":undefined
  const accepted=item.postKey && texts?.approvedKeys?.includes(item.postKey)
  const available=item.postKey && texts?.availableKeys?.includes(item.postKey)
  const hold=item.postKey ? texts?.holds?.[item.postKey] : undefined
  const status=hold && {
    proposal:"შენი გადაწყვეტილება · ახალი ვარიანტი",
    brand:"რედაქტორი შენს პასუხს ელოდება",
    evidence:"გუნდმა ინფორმაცია უნდა გადაამოწმოს",
    wording:"რედაქტორმა ტექსტი უნდა დახვეწოს",
    visual:"გუნდმა ტექსტი და ვიზუალი უნდა შეათანხმოს",
    review:"რედაქტორმა ტექსტი უნდა გადაამოწმოს",
    basis:"რედაქტორმა ჩანაფიქრი ხელახლა უნდა შეაფასოს",
    incomplete:"გუნდმა მომზადება უნდა დაასრულოს",
  }[hold]
  const slides=item.frames ?? []
  const screen=item.onScreenText ?? []
  const caption=item.caption ?? item.copy
  return <article className="op-post op-written" id={controls && item.postKey?postId(controls.prefix,item):undefined} tabIndex={check?-1:undefined}>
    <div className="op-meta">
      <strong>{channelName(item.channel)}</strong>
      {item.format && <span>{formatName(item.format)}</span>}
      {item.postKey && texts?.availableKeys && (!order || order.state==="quote") && <span className="op-signoff" data-phase={accepted?"approved":available?"ready":"waiting"}>
        {accepted?"ტექსტი დამტკიცებულია":available?(check?.resolved.includes(item.postKey) || comparedTurn(controls?.desk,item.postKey)?"გადამოწმებულია · მონახაზი მზადაა":"მონახაზი მზადაა")
          :phase??status??"რედაქტორის გადასახედია"}
      </span>}
    </div>
    <h4>{item.title}</h4>
    {move && <small>შეთავაზებული თარიღი · {displayDate(move.to)}</small>}
    {item.postKey && <OrderMedia postKey={item.postKey} title={item.title}/>}
    {caption && <div className="op-caption"><span>პოსტის ტექსტი</span><p>{caption}</p></div>}
    {slides.length>0 && (!item.scenes || slides.some(frame=>frame.heading || frame.body)) && <details className="op-copy-detail">
      <summary>ბარათების ტექსტები · {slides.length}</summary>
      <ol>{slides.map((frame,i)=><li key={i}>
        <span>ბარათი {i+1}{item.scenes && !frame.heading && !frame.body && " · წარწერის გარეშე"}</span>
        {frame.heading && <strong>{frame.heading}</strong>}
        {frame.body && <p>{frame.body}</p>}
      </li>)}</ol>
    </details>}
    {(item.script || screen.length>0) && <details className="op-copy-detail">
      <summary>{item.script && screen.length ? "სცენარი და წარწერები" : item.script ? "სცენარი" : "წარწერები"}</summary>
      {item.script && <div><strong>სცენარი</strong><p>{item.script}</p></div>}
      {screen.length>0 && <div><strong>ეკრანზე გამოსატანი ტექსტი</strong>
        <ol>{screen.map((line,i)=><li key={i}>{line}</li>)}</ol>
      </div>}
    </details>}
    {!!item.soundPlan?.length && <details className="op-copy-detail">
      <summary>დაგეგმილი ხმა</summary>
      <ol>{item.soundPlan.map((cue,i)=><li key={i}>{cue}</li>)}</ol>
    </details>}
    {item.visualPreview && <details className="op-copy-detail">
      <summary>ვიზუალური ჩანაფიქრი</summary><p>{item.visualPreview}</p>
    </details>}
    <SceneDetails scenes={item.scenes}/>
    <CopyChanges item={item}/>
    {item.postKey && <RequestMarker postKey={item.postKey}/>}
    {issue && <div className="op-need">
      <p>{issue.reason}</p>
      {issue.question && <p><strong>{issue.question}</strong></p>}
    </div>}
    {item.postKey && <EditorDialogue postKey={item.postKey} title={item.title}/>}
  </article>
}

export function CopyPresentation({posts,week,objective}:{posts:ReadyPosts;week:string;objective:string}) {
  const desk=useContext(EditorContext)?.desk
  const total=desk?.texts?.total ?? posts.items.length
  const order=desk?.order
  const started=order && order.state!=="quote"
  const days=new Map<string,WrittenItem[]>()
  const counts=new Map<string,number>()
  for(const item of posts.items){
    const move=started && order.moves.find(row=>row.postKey===item.postKey)
    const date=move ? move.to : item.date
    if(!days.has(date))days.set(date,[])
    days.get(date)!.push(item)
    counts.set(item.channel,(counts.get(item.channel) ?? 0)+1)
  }
  return <div className="ps-studio op-studio op-texts" lang="ka">
    <PresentationCover byline="პასუხისმგებელი რედაქტორი">
      <div className="ps-meta"><span>{weekLabel(week)}</span></div>
      <h3>{started ? "კვირის პოსტები" : total ? total+" პოსტის მონახაზი" : "კვირის პოსტების მონახაზები"}</h3>
      {objective && <p className="ps-lead">{objective}</p>}
      <div className="op-counts">{[...counts].map(([channel,count])=><span key={channel}>
        {channelName(channel)} <strong>{count}</strong>
      </span>)}</div>
      <OrderLink/>
    </PresentationCover>
    {!started && desk?.weekDecision && <section className="we-recheck we-requests">
      <strong>{desk.weekDecision.additional?"დამატებითი დავალება":"კვირის გეგმაში დასაზუსტებელია"}</strong>
      <p>{desk.weekDecision.message}</p>
      <p>{desk.weekDecision.additional
        ? "ამ დავალების შესრულებამდე სხვა პოსტების განხილვა და დამტკიცება შეგიძლია."
        : "რედაქტორთან შეგიძლია განიხილო, როგორ შესრულდეს ეს მოთხოვნა."}</p>
    </section>}
    {!started && <TeamReview items={posts.items}/>}
    <EditorHead/>
    <div className="op-calendar">
      {[...days.keys()].sort().map(date=><section className="op-day" key={date} aria-label={displayDate(date)}>
        <time dateTime={date}>{displayDate(date)}</time>
        <div className="op-slots">
          {days.get(date)!.map((item,i)=><WrittenPost key={item.channel+"/"+(item.postKey ?? i)} item={item}/>)}
        </div>
      </section>)}
    </div>
    {!posts.approved && <EditorFooter/>}
    <WeeklyOrder/>
  </div>
}
