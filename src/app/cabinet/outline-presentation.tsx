import { displayDate, weekLabel } from "../../application/dashboard/model"
import { SOCIAL_CHANNEL_NAMES, isSocialChannel } from "../../core/domain/operating-policy"
import type { PostFormat } from "../../blueprints/social/weekly-planning/posts"
import type { OutlineDocument } from "../../lib/brand/outline-document"
import type { StudioSnapshot } from "../../lib/brand/studio-model"
import { useContext } from "react"
import { EditorContext, EditorDialogue, EditorHead, EditorFooter, RequestMarker } from "./weekly-dialogue"
import { PresentationCover } from "./presentation"

type Item = OutlineDocument["items"][number]
const formats: Record<PostFormat,string> = {
  text:"ტექსტური პოსტი", image:"პოსტი სურათით", carousel:"კარუსელი",
  reel:"Reel", video:"ვიდეოპოსტი", story:"Story", video_story:"ვიდეო Story",
}
const channelName = (channel:string) => isSocialChannel(channel) ? SOCIAL_CHANNEL_NAMES[channel] : channel
const formatName = (format:string) => Object.hasOwn(formats,format) ? formats[format as PostFormat] : format
const unique = (rows:string[] = []) => [...new Set(rows.map(row=>row.trim()).filter(Boolean))]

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
      {editor.length>0 && <div><dt>კვირის რედაქტორი</dt><dd>{editor.map(text=><p key={text}>{text}</p>)}</dd></div>}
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
    <PresentationCover byline="კვირის რედაქტორი">
      <div className="ps-meta"><span>{doc.brand}</span><span>{weekLabel(doc.week)}</span></div>
      <h3>{doc.items.length ? doc.items.length+" პოსტის მონახაზი" : "ამ კვირაში პოსტები დაგეგმილი არ არის"}</h3>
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

function WrittenPost({item}:{item:WrittenItem}) {
  const texts=useContext(EditorContext)?.desk.texts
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
  return <article className="op-post op-written">
    <div className="op-meta">
      <strong>{channelName(item.channel)}</strong>
      {item.format && <span>{formatName(item.format)}</span>}
      {item.postKey && texts?.availableKeys && <span className="op-signoff" data-phase={accepted?"approved":available?"ready":"waiting"}>
        {accepted?"ტექსტი დამტკიცებულია":available?"ტექსტი მზადაა დასამტკიცებლად":status??"რედაქტორის გადასახედია"}
      </span>}
    </div>
    <h4>{item.title}</h4>
    {caption && <div className="op-caption"><span>პოსტის ტექსტი</span><p>{caption}</p></div>}
    {slides.length>0 && <details className="op-copy-detail">
      <summary>ბარათების ტექსტები · {slides.length}</summary>
      <ol>{slides.map((frame,i)=><li key={i}>
        <span>ბარათი {i+1}</span>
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
    {item.visualPreview && <details className="op-copy-detail">
      <summary>ვიზუალური ჩანაფიქრი</summary><p>{item.visualPreview}</p>
    </details>}
    {item.postKey && <RequestMarker postKey={item.postKey}/>}
    {item.postKey && <EditorDialogue postKey={item.postKey} title={item.title}/>}
  </article>
}

export function CopyPresentation({posts,week,objective}:{posts:ReadyPosts;week:string;objective:string}) {
  const total=useContext(EditorContext)?.desk.texts?.total ?? posts.items.length
  const days=new Map<string,WrittenItem[]>()
  const counts=new Map<string,number>()
  for(const item of posts.items){
    if(!days.has(item.date))days.set(item.date,[])
    days.get(item.date)!.push(item)
    counts.set(item.channel,(counts.get(item.channel) ?? 0)+1)
  }
  return <div className="ps-studio op-studio op-texts" lang="ka">
    <PresentationCover byline="კვირის რედაქტორი">
      <div className="ps-meta"><span>{weekLabel(week)}</span></div>
      <h3>{total ? total+" პოსტის ტექსტი" : "კვირის ტექსტები"}</h3>
      {objective && <p className="ps-lead">{objective}</p>}
      <div className="op-counts">{[...counts].map(([channel,count])=><span key={channel}>
        {channelName(channel)} <strong>{count}</strong>
      </span>)}</div>
    </PresentationCover>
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
  </div>
}
