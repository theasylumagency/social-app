import { displayDate, weekLabel } from "../../application/dashboard/model"
import { SOCIAL_CHANNEL_NAMES, isSocialChannel } from "../../core/domain/operating-policy"
import type { PostFormat } from "../../blueprints/social/weekly-planning/posts"
import type { OutlineDocument } from "../../lib/brand/outline-document"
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
  const needs = unique(item.needs)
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

/** An owner-facing, read-only view of the completed schedule. Opening a
 * rationale never requests a rewrite, authorises production, or submits a post. */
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
    {days.size>0 && <div className="op-calendar">
      {[...days.keys()].sort().map(date=><section className="op-day" key={date} aria-label={displayDate(date)}>
        <time dateTime={date}>{displayDate(date)}</time>
        <div className="op-slots">
          {days.get(date)!.map((item,i)=><Placement key={i} item={item}/>)}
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
