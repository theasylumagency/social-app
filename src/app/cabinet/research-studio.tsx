"use client"

import { BrandMemoryGoal, DecisionGuides, ExperienceCases } from "../brand-experience"
import { IntakeView, NetworkReview, Outcome, ProgressView, StudioResult, type StudioContext } from "./studio-path"
import { orderStep } from "./weekly-order"
import { WeeklyPrevious } from "./weekly-previous"
import { OriginalVideos } from "./original-videos"
import { OutlinePresentation, CopyPresentation } from "./outline-presentation"
import { EditorContext, EditorHead, TeamMaterials, type EditorCommand } from "./weekly-dialogue"
import { Presentation } from "./presentation"
import { Dictation } from "../dictation"
import { BrandMaterials } from "./brand-materials"
import { SOCIAL_CHANNEL_NAMES, SOCIAL_CHANNELS, isSocialChannel } from "../../core/domain/operating-policy"
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { displayDate, isWeek, weekLabel } from "../../application/dashboard/model"
import type { StrategyExcerpt, StudioSnapshot } from "../../lib/brand/studio-model"

type Props = StudioContext & { video?:boolean; inline?: boolean; tab: "brand" | "strategy" | "week" | "content"; enabled: boolean }
type Command = "editor-texts" | "write" | "approve" | "read" | "start" | "confirm" | "strategy" | "accept" | "talk" | "week" | "posts" | "retry" | "retry-held"
type Change = Exclude<Command, "read" | "talk">
type ActionName = Command | "restore" | "undo" | "replan" | "fresh" | EditorCommand
const titles = {
  brand: "ბრენდის სიღრმისეული კვლევა",
  strategy: "კვლევაზე დაფუძნებული სტრატეგია",
  week: "კვლევიდან კვირის გეგმამდე",
  content: "კვირის პოსტების მონახაზები",
}
const buttons: Record<Change, string> = {
  "editor-texts":"ტექსტების დამტკიცება", write:"მონახაზების მომზადება", approve:"გეგმისა და ტექსტების დამტკიცება",
  start: "ბრენდის კვლევის დაწყება", confirm: "კვლევას ვადასტურებ", strategy: "სტრატეგიის მომზადება",
  accept: "ვეთანხმები სტრატეგიას", week: "კვირის დაგეგმვა", posts: "პოსტების ჩანაფიქრების მომზადება",
  retry: "ხელახლა ცდა", "retry-held": "მხოლოდ გადადებული ჩანაფიქრების ხელახლა მომზადება",
}
const labels = { study: "კვლევა", strategy: "სტრატეგია", plan: "კვირის გეგმა", posts: "პოსტები" }
const steps = ["study", "strategy", "plan", "posts"] as const
type Step = typeof steps[number]
const states: Record<string, string> = {
  review:"არხების გეგმა მზადაა",
  draft: "დასაწყები", queued: "რიგშია", running: "მზადდება", failed: "შეჩერდა",
  proposed: "განსახილველი", ready: "მზადაა", confirmed: "დადასტურებულია", approved: "დამტკიცებულია",
  superseded: "წინა ვერსია", changesRequested: "დასაზუსტებელია",
}
const waiting = (value?: string) => value === "queued" || value === "running"

function nextAction({ study, channelStudy, strategy, plan, posts, editor }: StudioSnapshot): Change | null {
  if(editor?.order)return null
  const materialReview=editor?.turns.some(t=>t.action==="apply" && t.material)
  if(editor?.turns.some(t=>t.status==="pending" || (t.action==="apply" && !t.material)))return null
  if(materialReview && !(editor?.stage==="copy" && posts?.status==="ready"))return null
  const existing = [study, channelStudy, strategy, plan, posts]
  if (existing.some(item => waiting(item?.status))) return null
  if (existing.some(item => item?.status === "failed")) return "retry"
  if (!study || study.status === "draft") return strategy || plan || posts ? null : "start"
  if (study.status === "ready") return "confirm"
  if (study.status !== "confirmed") return null
  if (channelStudy!==undefined && (channelStudy?.status!=="ready" || !channelStudy.active.length)) return null
  if (!strategy) return plan || posts ? null : "strategy"
  if (strategy.status === "proposed") return "accept"
  if (strategy.status !== "approved") return null
  if (!plan) return posts ? null : "week"
  if(posts?.status==="review")return posts.presentation || posts.items.length ? "write" : null
  if(posts?.status==="ready" && !posts.approved && posts.items.length && !posts.tasks.length && !posts.held &&
    !materialReview && !editor?.requests.length && !editor?.internalCount && !editor?.blocked)return "approve"
  if(posts?.status==="ready" && !posts.approved && posts.items.length && !posts.held &&
    editor?.stage==="copy" && editor.writable && editor.texts && editor.texts.available>0)return "editor-texts"
  if(materialReview)return null
  if (posts?.status === "ready" && posts.held?.canRetry && posts.held.items.length) return "retry-held"
  return !posts && ["ready", "approved"].includes(plan.status) ? "posts" : null
}

function List({ rows }: { rows: string[] }) {
  return rows.length ? <ul>{rows.map((row, index) => <li key={index}>{row}</li>)}</ul> : null
}

function Drafts({ posts, view }: { posts: NonNullable<StudioSnapshot["posts"]>; view: StudioSnapshot }) {
  const structured=!!view.editor && posts.status==="ready"
  if (posts.presentation && posts.status==="review") return <OutlinePresentation document={posts.presentation}/>
  return <>
    {posts.approved && !view.editor?.order && <p>გეგმა და ტექსტები დამტკიცებულია. გამოქვეყნების უფლება ამ მოქმედებით არ გაცემულა.</p>}
    {posts.status==="review"&&<p>არხების სპეციალისტებმა შეარჩიეს იდეები, ფორმატები და თარიღები. ქვემოთ ჩანს თითოეული არჩევანის მიზეზი. ტექსტები ჯერ არ დაგვიწერია.</p>}
    {!structured && !!posts.decisions?.length&&<details><summary>როგორ მიიღეს გუნდებმა გადაწყვეტილებები</summary><List rows={posts.decisions}/></details>}
    {posts.held && <div className="rs-check">
      <h3>გადადებულია {posts.held.items.length} ჩანაფიქრი</h3>
      <List rows={posts.held.items.map(h => (isSocialChannel(h.channel) ? SOCIAL_CHANNEL_NAMES[h.channel] + " · " : "")
        + (h.reason === "neither" ? "ორივე ვარიანტი გადასამუშავებელია." : "შესწორების შემდეგ საკითხი ისევ დასაზუსტებელია."))} />
    </div>}
    {structured && <CopyPresentation posts={posts} week={view.week} objective={view.plan?.objective ?? ""}/>}
    {!structured && (posts.items.length > 0 || posts.tasks.length > 0 || posts.notes.length > 0) && <details className="rs-check">
      <summary>გამოქვეყნებამდე{posts.tasks.length ? " · შესამოწმებელია "+posts.tasks.length+" საკითხი" : ""}</summary>
      {posts.tasks.length ? <List rows={posts.tasks} /> : <p>შეადარე ტექსტი წყაროს. გადაამოწმე გამოსახულების სიზუსტე და გამოყენების უფლება.</p>}
      {posts.notes.length > 0 && <><strong>რედაქტორის შენიშვნები</strong><List rows={posts.notes} /></>}
    </details>}
    {!structured && posts.items.map((item, index) => <article key={index} className="rs-draft">
      <small>{isSocialChannel(item.channel) ? SOCIAL_CHANNEL_NAMES[item.channel] : item.channel} · {item.date}</small>
      <h3>{item.title}</h3>
      {item.copy && <div className="rs-copy">{item.copy}</div>}
      {item.visual && <div className="rs-visual"><strong>ვიზუალური მასალა</strong><p>{item.visual}</p></div>}
    </article>)}
  </>
}

function Recommendation({strategy}:{strategy:StrategyExcerpt}) {
  return <>
    {strategy.advice?.revisionSummary && <div className="rs-check">
      <strong>რა შეიცვალა და რატომ</strong><p>{strategy.advice.revisionSummary}</p>
    </div>}
    {strategy.objective && <h3>{strategy.objective}</h3>}
    {strategy.rationale && <p>{strategy.rationale}</p>}
    <BrandMemoryGoal choice={strategy.brandMemory} />
    {strategy.advice&&<><strong>რეკომენდაცია ხარჯზე</strong><p>{strategy.advice.spend}</p>
      <strong>როდის გადავხედავთ გადაწყვეტილებას</strong><p>{strategy.advice.reviewWhen}</p></>}
    {strategy.brief&&<><h3>კვირის მიზანი</h3><p>{strategy.brief.goal}</p>
      <strong>აუდიტორია</strong><p>{strategy.brief.audience}</p>
      <List rows={strategy.brief.byChannel.map(item=>(isSocialChannel(item.channel)?SOCIAL_CHANNEL_NAMES[item.channel]:item.channel)+" · "+item.audience)}/></>}
  </>
}
function Material({ view, step }: { view: StudioSnapshot; step: Step }) {
  const { study, strategy, plan, posts } = view
  if (step === "study" && study) return <>
    {study.status!=="failed"&&(study.presentation ? <Presentation document={study.presentation}/> : study.summary && <p>{study.summary}</p>)}
    <DecisionGuides rows={study.decisionGuides} />
    <ExperienceCases rows={study.experience} />
    {study.ownerResponses?.map((r,i)=><div className="rs-answer" key={i}><strong>{r.question}</strong><p>{r.answer}</p></div>)}
  </>
  if (step === "strategy" && strategy) {
    const note=strategy.clarification
    return <>
      <Recommendation strategy={view.previousOrder && strategy.brief && view.plan?.objective
        ? {...strategy,brief:{...strategy.brief,goal:view.plan.objective}} : strategy}/>
      {note && <>
        <div className="rs-answer"><strong>შენი დაზუსტება</strong><p>{note.statement}</p></div>
        <details>
          <summary className="rs-row">წინა შეთავაზება · ვერსია {note.previous.revision}</summary>
          <div className="rs-material"><Recommendation strategy={note.previous}/></div>
        </details>
      </>}
    </>
  }
  if (step === "plan" && plan) return <>
    {view.previousOrder && plan.objective && <small>სტრატეგიული დირექტორი · კვირის მიზანი · ვერსია {plan.version}</small>}
    {plan.objective && <h3>{plan.objective}</h3>}
    <List rows={plan.directions} />
    {!posts && <EditorHead/>}
  </>
  return posts && (posts.presentation || posts.items.length || posts.tasks.length || posts.notes.length || posts.held || view.editor)
    ? <><Drafts posts={posts} view={view}/><TeamMaterials/></> : null
}

const stageLabels:Record<string,string>={
  sources:"ვკითხულობთ წყაროებს",understanding:"ვსწავლობთ ბრენდს და მის შეთავაზებას",
  specialists:"Facebook-ის, Instagram-ისა და LinkedIn-ის სპეციალისტები აფასებენ თითოეულ არხს",
  market_review:"ვადარებთ ადგილობრივ და საერთაშორისო შეთავაზებებს",audiences:"ვიკვლევთ აუდიტორიას",
  buyer_decision:"ვიკვლევთ, როგორ იღებენ მყიდველები გადაწყვეტილებას",profiles:"ვარჩევთ, როგორ მივმართოთ თითოეულ აუდიტორიას",
  envelope:"ვაჯამებთ კვლევას",presentation:"სტრატეგიული დირექტორი ამზადებს პრეზენტაციას",
}
function ResearchProgress({study}:{study:NonNullable<StudioSnapshot["study"]>}) {
  const p=study.progress
  if(!p)return null
  const clock=Math.floor(p.elapsed/60)+" წთ "+p.elapsed%60+" წმ"
  const failed=study.status==="failed"
  return <div className="rs-progress">
    {failed&&study.stage&&<strong>შეჩერებული სამუშაო · {stageLabels[study.stage]??"კვლევა"}</strong>}
    <small>{!failed&&study.status==="running"?"მიმდინარე ეტაპი · "+clock+" · ":""}
      {p.attempts>0?"მცდელობა "+(failed?p.attempts:p.attempts+1):""}</small>
    {p.sources>0&&<p>შენახულია {p.sources} წყარო{p.comparisons>0?" · "+p.comparisons+" შესადარებელი შეთავაზება":""}
      {p.audiences>0?" · "+p.audiences+" სავარაუდო აუდიტორია":""}</p>}
    {!failed&&<small>გვერდი ავტომატურად ახლდება. შეგიძლია დახურო და მოგვიანებით დაბრუნდე.</small>}
  </div>
}
function StepResults({ view, tab, ctx, disabled }: { view: StudioSnapshot; tab: Props["tab"]; ctx:StudioContext; disabled:boolean }) {
  const focus = { brand: "study", strategy: "strategy", week: "plan", content: "posts" }[tab]
  const latest = [...steps].reverse().find(key => view[key])
  return <div className="rs-phases">{steps.map((step, index) => {
    const item = view[step]
    const label = <><span className="rs-number">0{index + 1}</span>{labels[step]}</>
    if (!item || item.status === "draft" ||
        (waiting(item.status) && !(step==="strategy" && view.strategy?.clarification))) return null
    if(step==="study" && item.status!=="failed"){
      const study=<Material step={step} view={view}/>
      if(item.status==="ready"&&view.channelStudy?.status==="ready"&&!view.strategy)
        return <StudioResult key="basis" view={view} ctx={ctx} disabled={disabled}>{study}</StudioResult>
      return <div key="basis">
        {item.status==="ready" || focus==="study" ? study :
          <details><summary className="rs-row">დადასტურებული კვლევა</summary>{study}</details>}
        {view.channelStudy && (view.strategy ?
          <details><summary className="rs-row">არხების შეფასება</summary><NetworkReview study={view.channelStudy}/></details> :
          <NetworkReview study={view.channelStudy}/>)}
      </div>
    }
    const failed = item.status === "failed"
    const status = step==="posts" && view.editor?.order ? orderStep[view.editor.order.state]
      : step==="posts" && view.posts?.approved ? "დამტკიცებულია"
      : step==="posts" && view.posts?.status==="ready" && view.editor && !view.posts.held
        ? view.editor.recheck?.state==="pending" ? "გუნდი პოსტებს ამოწმებს"
        : view.editor.turns.some(t=>t.status==="pending") ? "რედაქტორი პასუხს ამზადებს"
        : view.editor.turns.some(t=>t.action==="apply") ? "განსახილველი ცვლილება"
        : view.editor.recheck?.unresolved.some(issue=>issue.question) ? "რედაქტორის შეკითხვა"
        : view.editor.recheck?.state==="failed" || view.editor.recheck?.failed.length ? "გადამოწმება ვერ დასრულდა"
        : view.editor.recheck?.state==="available" || view.editor.recheck?.unresolved.length ? "ნაწილი დასაზუსტებელია"
        : view.editor.texts?.approved && view.editor.texts.approved===view.editor.texts.total ? "ტექსტები დამტკიცებულია"
        : view.editor.requests.some(r=>!r.teamMaterial && !r.photo?.turnId) ? "რედაქტორის შეკითხვა" : "მონახაზები განსახილველად"
      : step === "posts" && view.posts?.held
      ? view.posts.items.length ? "ნაწილობრივ მზადაა" : "გადადებულია"
      : states[item.status] ?? "გადასახედი"
    const showCurrent=focus===step && !(step==="plan" && !!view.posts)
    return <details key={step + item.status} data-phase={step} open={failed || showCurrent || (latest===step &&
      !(step==="strategy" && tab==="week" && item.status==="approved"))}>
      <summary className="rs-row">{label}<small>{status}</small></summary>
      <div className="rs-material">
        {failed && <p role="alert">{item.error || "ეს ეტაპი ვერ დასრულდა. სცადე ხელახლა."}</p>}
        <Material step={step} view={view} />
      </div>
    </details>
  })}</div>
}

type Strategy = NonNullable<StudioSnapshot["strategy"]>
type Turn = NonNullable<Strategy["conversation"]>[number]

function Exchange({turn}:{turn:Turn}) {
  return <div className="rs-exchange">
    <div className="rs-customer">
      <small>შენ · სტრატეგიის ვერსია {turn.revision}</small>
      <p>{turn.question}</p>
    </div>
    {turn.status==="done" && turn.reply && <div className="rs-director-reply">
      <strong>UNDA · სტრატეგიული დირექტორი</strong>
      <p>{turn.reply}</p>
      {turn.decision && <small>{{answer:"სტრატეგია უცვლელია",clarify:"საჭიროა დაზუსტება",
        revise:"დირექტორმა სტრატეგიის გადახედვა გადაწყვიტა"}[turn.decision]}</small>}
    </div>}
  </div>
}

function DirectorDialogue({strategy, writable, disabled, send}:{
  strategy:Strategy; writable:boolean; disabled:boolean; send:(fields:FormData)=>void
}) {
  const id=useId()
  const input=useRef<HTMLTextAreaElement>(null)
  const history=strategy.conversation ?? []
  const latest=history.at(-1)
  const pending=latest?.status==="pending"
  const failed=latest?.status==="failed"
  const [open,setOpen]=useState(!!latest)
  const [issue,setIssue]=useState("")
  const [listening,setListening]=useState(false)
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(disabled || pending || listening || !writable)return
    const fields=new FormData(event.currentTarget)
    const comment=fields.get("comment")
    if(typeof comment!=="string" || !comment.trim() || comment.length>3000) {
      setIssue("შეიყვანე შეტყობინება. შეგიძლია გამოიყენო მაქსიმუმ 3 000 სიმბოლო.")
      input.current?.focus()
      return
    }
    setIssue("")
    fields.set("comment",comment.trim())
    send(fields)
  }
  return <section className="rs-director" aria-labelledby={id+"-title"}>
    <button type="button" className="rs-talk-toggle" id={id+"-title"} aria-expanded={open}
      aria-controls={id} onClick={()=>{setOpen(!open);setListening(false)}}>
      <svg aria-hidden="true" width="22" height="22" fill="none" viewBox="0 0 24 24"
        stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="M7 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-6l-6 4zM7 9h10M7 13h6"/>
      </svg>
      სტრატეგიულ დირექტორთან საუბარი
    </button>
    <div className="rs-thread" id={id} hidden={!open}>
      {history.length>1 && <details className="sp-detail">
        <summary>წინა მიმოწერა · {history.length-1}</summary>
        {history.slice(0,-1).map(turn=><Exchange key={turn.id} turn={turn}/>)}
      </details>}
      <div aria-live="polite">
        {latest && <Exchange turn={latest}/>}
        {pending && <p className="rs-dialogue-state">სტრატეგიული დირექტორი პასუხს ამზადებს…</p>}
        {failed && <p role="alert">პასუხი ვერ მივიღეთ. შეგიძლია შეტყობინება შეასწორო და ხელახლა გაგზავნო.</p>}
      </div>
      {writable && !pending && <form key={latest?.id ?? "new"} onSubmit={submit}>
        <fieldset disabled={disabled}>
          {!latest && <p>დირექტორი გიპასუხებს და გადაწყვეტს, სჭირდება თუ არა სტრატეგიას გადახედვა. ახალ ვერსიას შენ ამტკიცებ.</p>}
          <label htmlFor={id+"-message"}>{latest?"შენი პასუხი ან ახალი კითხვა":"რა გინდა ჰკითხო ან გაუზიარო დირექტორს?"}</label>
          <textarea ref={input} id={id+"-message"} name="comment" rows={3} required maxLength={3000}
            data-dictation-inline defaultValue={failed?latest.question:""} onInput={()=>setIssue("")}/>
          {issue && <p role="alert">{issue}</p>}
          <div className="rs-intake-actions">
            <button className="cab-button" type="submit" disabled={disabled || listening}>{failed?"ხელახლა გაგზავნა":"გაგზავნა"}</button>
            {open && <Dictation variant="study" target={input} onBusy={setListening} disabled={disabled}/>}
          </div>
        </fieldset>
      </form>}
    </div>
  </section>
}

function Action({ cmd, view, disabled, send }: {
  cmd: Change; view: StudioSnapshot; disabled: boolean; send: (cmd: Change, data: FormData) => void
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disabled) send(cmd,new FormData(event.currentTarget))
  }
  return <form className={cmd==="editor-texts"?"we-approval":undefined} onSubmit={submit}>
    <fieldset disabled={disabled}>
      {cmd === "start" && <>
        <label>პოსტების ენა<select name="language" defaultValue="ka">
          <option value="ka">ქართული</option><option value="en">ინგლისური</option>
        </select></label>
        <p>კვლევისთვის შენახულ ბრენდის პროფილს გამოვიყენებთ. შედეგის გაცნობის შემდეგ გადაწყვეტ, როგორ გავაგრძელოთ.</p>
      </>}
      {cmd === "confirm" && <>
        <h2>შენი შეფასება</h2>
        <p>შეგიძლია შეავსო მხოლოდ ის, რაც იცი. უპასუხო კითხვას ღიად დავტოვებთ.</p>
        {(view.study?.presentation?.questions ?? view.study?.questions.map(question=>({question,whyItMatters:""})))?.map((q,i)=>
          <label className="rs-answer" key={i}><strong>{q.question}</strong>
            {q.whyItMatters&&<small>{q.whyItMatters}</small>}
            <textarea name="answer" rows={2} maxLength={2000} placeholder="პასუხი · სურვილისამებრ"/>
          </label>)}
        <label className="rs-answer"><strong>რას შეასწორებდი ან დაამატებდი?</strong>
          <textarea name="correction" rows={3} maxLength={2000} placeholder="დაზუსტება · სურვილისამებრ"/></label>
        {!!view.study?.goals.length && <fieldset>
          <legend>რომელი მიზნების გათვალისწინება გინდა? არჩევა სურვილისამებრ შეგიძლია.</legend>
          {view.study.goals.map(g => <label key={g.id} className="rs-goal">
            <input type="checkbox" name="goal" value={g.id} />{g.title}
          </label>)}
        </fieldset>}
        <p>შენს პასუხებს სტრატეგიის მომზადებისას გავითვალისწინებთ. კვლევის დადასტურება გამოქვეყნების უფლებას არ გვაძლევს.</p>
      </>}
      {cmd === "strategy" && <p>კვლევის მიხედვით შევარჩევთ აუდიტორიას, მიზანსა და არხებს. რეკომენდაციას შენ განიხილავ.</p>}
      {cmd === "accept" && <p>დადასტურების შემდეგ ამ მიზანს კვირის დაგეგმვისას გამოვიყენებთ.</p>}
      {cmd==="week" && view.strategy?.brief?.goal && <div className="rs-week-goal"><strong>კვირის მიზანი</strong><p>{view.strategy.brief.goal}</p></div>}
      {cmd === "week" && <label>ამ კვირაში რას მივაქციოთ განსაკუთრებული ყურადღება? (სურვილისამებრ)
        <textarea name="priority" rows={3} maxLength={1200} placeholder="თუ ველს ცარიელს დატოვებ, შეთანხმებულ მიზანს დავეყრდნობით." />
      </label>}
      {cmd === "posts" && <p>გუნდი თითოეული არხისთვის შეარჩევს იდეებს, ფორმატებსა და თარიღებს. მონახაზების მომზადებამდე განრიგს ერთად გადავხედავთ.</p>}
      {cmd==="write"&&<p>თითოეულ პოსტს დავურთავთ ტექსტს და, საჭიროების მიხედვით, ვიზუალურ ჩანაფიქრს, ბარათების შინაარსს ან სცენარს.</p>}
      {cmd==="editor-texts" && view.editor?.texts && <div className="we-signoff">
        <input type="hidden" name="approved" value="yes"/>
        <strong>შეგიძლია დაამტკიცო {view.editor.texts.available} პოსტის ტექსტი.</strong>
        {view.editor.texts.availableKeys && view.posts && view.editor.texts.available<view.editor.texts.total &&
          <details className="we-eligible"><summary>რომელ პოსტებს ვამტკიცებ?</summary>
            <ul>{view.posts.items.filter(row=>row.postKey && view.editor?.texts?.availableKeys?.includes(row.postKey)).sort((a,b)=>a.date.localeCompare(b.date)).map(row=>
              <li key={row.postKey+"-"+row.channel}>{displayDate(row.date)} · {isSocialChannel(row.channel)?SOCIAL_CHANNEL_NAMES[row.channel]:row.channel} · {row.title}</li>)}</ul>
          </details>}
        <p>ფოტოები და ვიდეოები ცალკე განიხილება. ამ ღილაკით წარმოება და გამოქვეყნება არ დაიწყება.</p>
      </div>}
      {cmd==="approve"&&<label><input type="checkbox" required name="approved" value="yes"/> გავეცანი განრიგსა და ტექსტებს. დამტკიცების შემდეგ ამ ვერსიის გაუქმება აქედან აღარ შემეძლება. ვიდეოს შექმნა და გამოქვეყნება ცალკე დასტურდება.</label>}
      {cmd === "retry-held" && <p>ხელახლა მომზადება AI-ის დამატებით გამოყენებას მოითხოვს და შეიძლება ხარჯი გამოიწვიოს. მომზადებული პოსტები უცვლელი დარჩება.</p>}
      <button className="cab-button" type="submit" disabled={disabled}>{buttons[cmd]}</button>
    </fieldset>
  </form>
}

// Mount only after an explicit open. All automatic requests are reads.
// Reject late responses when a brand or section has been replaced.
function Session(ctx: Props) {
  const { brandId, tab, enabled, inline, brandName, video }=ctx
  const [view, setView] = useState<StudioSnapshot | null>(null)
  const [pending, setPending] = useState<ActionName | null>("read")
  const [error, setError] = useState<{message:string;talk:boolean;editor:boolean;action:ActionName}|null>(null)
  const [photoId,setPhotoId]=useState("")
  const active = useRef<AbortController | null>(null)
  const stageAnchor = useRef<HTMLDivElement>(null)
  const editorPrefix=useId()
  const follow = useRef<"posts"|"plan"|"order"|null>(null)
  const request = useCallback(async (cmd: ActionName, fields = new FormData()) => {
    if (active.current || (cmd !== "read" && !enabled)) return
    const controller = new AbortController()
    active.current = controller
    setPending(cmd); setError(null)
    if(cmd==="produce" || cmd==="reopen")follow.current="order"
    if(cmd==="editor-material")setPhotoId(String(fields.get("requestId") ?? ""))
    const fail=(message:string)=>setError({message,talk:cmd==="talk",editor:cmd.startsWith("editor"),action:cmd})
    fields.set("action", "studio." + cmd)
    fields.set("id", brandId)
    const timeout = setTimeout(() => controller.abort(), cmd==="editor-material" ? 90_000 : 45_000)
    try {
      const response = await fetch("/cabinet/brand", { method: "POST", body: fields, cache: "no-store", signal: controller.signal })
      const data = await response.json().catch(() => null)
      if (active.current !== controller) return
      if (!response.ok) {
        const fallback = response.status === 413 && cmd==="editor-material" ? "ფოტოები ზედმეტად დიდია. შეამცირე მათი ჯამური ზომა და სცადე ხელახლა." :
          response.status === 409 ? "მონაცემები შეიცვალა. ჯერ განაახლე შედეგი." :
          response.status === 403 ? "შეამოწმე ბრენდი და გამოწერის სტატუსი." : "მოთხოვნა ვერ შესრულდა."
        fail(typeof data?.message === "string" && /[ა-ჰ]/u.test(data.message) ? data.message : fallback)
        return
      }
      if (!data || !isWeek(data.week) || typeof data.token !== "string" || !steps.every(k => k in data))
        throw Error()
      setView(data)
      if (inline && tab==="strategy" && cmd==="accept" && data.strategy?.status==="approved") {
        window.location.assign("/cabinet?tab=week")
      }
      if(cmd==="posts" || cmd==="write" || cmd==="retry-held" || cmd==="retry"&&data.posts) follow.current="posts"
      if(cmd==="week" || cmd==="replan" || cmd==="retry"&&data.plan&&!data.posts) follow.current="plan"
      if(cmd==="undo" && fields.get("undo")==="outline") follow.current="plan"
    } catch {
      if (active.current === controller) fail(cmd === "read" ? "შედეგი ვერ ჩაიტვირთა." : "შედეგი ვერ მივიღეთ. განმეორებამდე შეამოწმე მიმდინარე მდგომარეობა.")
    } finally {
      clearTimeout(timeout)
      if (active.current === controller) {
        active.current = null
        setPending(null)
      }
    }
  }, [brandId, enabled, inline, tab])
  useEffect(() => {
    const start = setTimeout(() => void request("read"), 0)
    return () => {
      clearTimeout(start)
      active.current?.abort()
      active.current = null
    }
  }, [request])
  const choosing = !!view?.intake
  useEffect(() => {
    if (!choosing && !view?.study) return
    // A browser history return after linking can restore a stale intake snapshot.
    function back(event: PageTransitionEvent) {
      if (event.persisted) void request("read")
    }
    window.addEventListener("pageshow", back)
    return () => window.removeEventListener("pageshow", back)
  }, [choosing, request, view?.study])
  const strategy=choosing ? null : view?.strategy
  const editing=!choosing && view?.editor?.turns.at(-1)?.status==="pending"
  const producing=!choosing && view?.editor?.order?.state==="working"
  const talking=strategy?.conversation?.at(-1)?.status==="pending" || editing
  const working = view && !choosing && (waiting(view.channelStudy?.status) ? "networks" : steps.find(step => waiting(view[step]?.status)))
  useEffect(() => {
    if ((!working && !talking && !producing) || pending || error) return
    const timer = setTimeout(() => void request("read"), talking ? 4_000 : producing ? 8_000 : 16_000)
    return () => clearTimeout(timer)
  }, [working, talking, producing, pending, error, view, request])
  const progress=view?.posts?.progress
  const phase=working==="posts"?progress?.phase:working
  useEffect(()=>{
    const focus=follow.current
    if(!focus || !view || pending)return
    const node=stageAnchor.current
    if(focus==="order"){
      follow.current=null
      const order=node?.parentElement?.querySelector<HTMLElement>(".wo-order") ?? node
      order?.focus({preventScroll:true})
      order?.scrollIntoView?.({block:"nearest"})
      return
    }
    if(error || working===focus){
      if(!error && node?.dataset.following===phase)return
      if(node)node.dataset.following=phase||focus
      if (error) follow.current=null
      node?.scrollIntoView?.({block:"start"})
      return
    }
    follow.current=null
    if(node)delete node.dataset.following
    const result=node?.parentElement?.querySelector<HTMLElement>('[data-phase="'+focus+'"]')
    result?.scrollIntoView?.({block:"start"})
  },[phase,working,view,pending,error])
  const cmd = view && !choosing && nextAction(view)
  const writable = !!strategy?.canTalk && enabled && !working
  const blocked = !!pending || !!error || talking
  const dialogueError = error && (error.talk || (talking && !editing))
  const refresh = <button className="cab-tool" type="button" disabled={!!pending} onClick={() => void request("read")}>
    {error ? "მდგომარეობის გადამოწმება" : "შედეგის განახლება"}
  </button>
  return <div className="rs-session" aria-busy={!!pending}>
    {ctx.receipt&&<p className="sp-receipt">{ctx.receipt}</p>}
    <Outcome value={ctx.outcome}/>
    {(!dialogueError && (error||!inline&&!choosing)||view?.plan)&&<div className="rs-toolbar">
      {view?.plan&&<strong>{weekLabel(view.week)} · მიმდინარე კვირა</strong>}
      {!dialogueError && refresh}
    </div>}
    <div ref={stageAnchor} className="rs-follow">
    {error && !dialogueError && <p role="alert">{error.message}</p>}
    <div role="status" aria-atomic="true">
      {pending && pending !== "read" ? "მოთხოვნა იგზავნება…" : working && working!=="study" && !error
        ? working==="posts" && progress ? <div className="rs-outline-status">
            <span>{progress.phase==="outline"?"პოსტების ჩანაფიქრები მზადდება":"მონახაზები მზადდება"}</span>
            <strong>{progress.stage}</strong>
            <p>{progress.detail}</p>
            <small>გვერდი ავტომატურად ახლდება. {progress.phase==="outline"?"ტექსტების დაწერამდე განრიგს შენ განიხილავ.":"გამოქვეყნება ცალკე დასტურდება."}</small>
          </div> : (working==="networks" ? "სამივე არხს ვაფასებთ" :
          working==="strategy" && view?.strategy?.clarification ? "შენი დაზუსტება მივიღეთ. გუნდი სტრატეგიას ხელახლა განიხილავს" :
          working==="plan" && view?.previousOrder ? "სტრატეგიული დირექტორი ამ კვირის მიზანს ხელახლა განსაზღვრავს" :
          labels[working]+" მზადდება")+". შეგიძლია მოგვიანებით დაბრუნდე."
        : pending&&!view ? "კვლევის მონაცემები იტვირთება…" : ""}
    </div>
    </div>
    {view?.intake && <IntakeView ctx={ctx} previous={view.previousResearch} intake={view.intake} enabled={enabled} disabled={!!pending || !!error}
      start={() => {
        const fields = new FormData()
        fields.set("expected", view.token)
        fields.set("language", "ka")
        void request("start", fields)
      }}/>}
    {working==="study"&&view?.study&&!error&&<ProgressView study={view.study} brandName={brandName||"ბრენდი"} previous={view.previousResearch}/>}
    {!choosing && view?.study?.progress&&view.study.status==="failed"&&<ResearchProgress study={view.study}/>}
    {!choosing && view && <EditorContext.Provider key={view.plan?.id} value={view.editor ? {
      desk:view.editor,prefix:editorPrefix,brand:brandId,disabled:blocked || !!working || !enabled,approved:!!view.posts?.approved || !!view.editor.order && view.editor.order.state!=="quote",
      problem:error && (error.editor || editing) ? error.message : undefined,
      sendingPhoto:pending==="editor-material"?photoId:undefined,
      failedPhoto:error?.action==="editor-material"?photoId:undefined,
      ordering:pending==="produce" || pending==="reopen"?pending:undefined,
      orderError:error?.action==="produce" || error?.action==="reopen" ? error.message : undefined,
      sendingTexts:pending==="editor-texts",failedTexts:error?.action==="editor-texts",
      sendingRecheck:pending==="editor-recheck",failedRecheck:error?.action==="editor-recheck",
      refresh:()=>void request("read"),
      send:(action,fields)=>{
        fields.set("expected",view.token)
        void request(action,fields)
      },
    } : null}>
      <StepResults view={view} tab={tab} ctx={ctx} disabled={blocked}/>
    </EditorContext.Provider>}
    {tab==="brand" && enabled && view?.canStartFresh && !working &&
      <details className="rs-check" key={view.token+"fresh"} data-fresh="">
        <summary>RODO-ს ახალი კვლევა</summary>
        <p>გუნდი თავიდან შეისწავლის საიტს, ბრენდის მასალებს და დაკავშირებულ გვერდებს. წინა კვლევა, სტრატეგია და კვირის პოსტები არქივში დარჩება. ახალ გუნდს მათ არ გადავცემთ.</p>
        <p>კავშირები, გამოწერა და კრედიტების ბალანსი უცვლელი დარჩება. ახალი კვლევის დაწყებით არაფერი გამოქვეყნდება და რეკლამა არ გაეშვება.</p>
        <form onSubmit={event=>{
          event.preventDefault()
          const fields=new FormData(event.currentTarget)
          if(fields.get("archive")!=="yes")return
          fields.set("expected",view.token)
          void request("fresh",fields)
        }}>
          <label><input type="checkbox" name="archive" value="yes" required disabled={blocked}/> წინა სამუშაო არქივში გადავიტანოთ და RODO-ს კვლევა თავიდან დავიწყოთ</label>
          <button className="cab-button" type="submit" disabled={blocked}>ახალი კვლევის დაწყება</button>
        </form>
      </details>}
    {tab==="brand" && view?.earlierCycle && <details className="rs-check" data-earlier-cycle="">
      <summary>RODO-ს წინა სამუშაო · {weekLabel(view.earlierCycle.week)}</summary>
      <p>არქივი მხოლოდ სანახავადაა. ეს მასალები ახალ კვლევაში არ გამოგვიყენებია.</p>
      {view.earlierCycle.document && <details><summary>წინა კვლევა</summary>
        <Presentation document={view.earlierCycle.document}/></details>}
      <details><summary>სტრატეგია და კვირის მიზანი</summary>
        <p>{view.earlierCycle.strategy.objective}</p><p>{view.earlierCycle.strategy.rationale}</p>
        <p>{view.earlierCycle.weeklyGoal}</p></details>
      <WeeklyPrevious order={view.earlierCycle.order}/>
    </details>}
    {tab==="week" && enabled && view?.canReplan && view.editor?.order?.state==="done" &&
      <details className="rs-check" key={view.token+"replan"} data-replan="">
        <summary>ამავე კვირის ახალი გეგმა</summary>
        <p>სტრატეგიული დირექტორი კვირის მიზანს თავიდან განსაზღვრავს. კვლევა, დამტკიცებული სტრატეგია და მუდმივი მითითებები შენარჩუნდება. წინა გეგმის ერთჯერადი დავალებები ახალ გეგმაში არ გადავა.</p>
        <p>{view.editor.order.count} პოსტი და მათი მასალები წინა ვერსიაში დარჩება. უკვე დახარჯულია {view.editor.order.spent} კრედიტი.
          ახალი გეგმის მომზადება დამატებით კრედიტებს არ ჩამოგაჭრის. პოსტების შექმნას ცალკე დაადასტურებ.</p>
        <button className="cab-button" type="button" disabled={blocked || !!working} onClick={()=>{
          const fields=new FormData()
          fields.set("expected",view.token)
          void request("replan",fields)
        }}>კვირის ხელახლა დაგეგმვა</button>
      </details>}
    {!enabled && <p>ხელოვნური ინტელექტის სერვისი დროებით მიუწვდომელია. შენახული მასალების ნახვა შეგიძლია.</p>}
    {view && strategy && (writable || !!strategy.conversation?.length) &&
      (tab==="strategy" || strategy.status!=="approved" || (talking&&!editing)) &&
      <DirectorDialogue key={strategy.id} strategy={strategy} writable={writable} disabled={blocked}
        send={fields=>{
          fields.set("expected",view.token)
          void request("talk",fields)
        }}/>}
    {dialogueError && <div className="rs-toolbar"><p role="alert">{error.message}</p>{refresh}</div>}
    {enabled && cmd && view && <Action key={cmd + (cmd==="week"?strategy?.id:view.token)} view={view} cmd={cmd} disabled={blocked}
      send={(action, fields) => {
        if (action !== "start") fields.set("expected", view.token)
        void request(action, fields)
      }} />}
    {!choosing && (tab==="week" || tab==="content") && <WeeklyPrevious order={view?.previousOrder}/>}
    {!choosing&&inline&&tab==="brand"&&view?.study&&["ready","confirmed"].includes(view.study.status)&&<><BrandMaterials brand={brandId}/>{video&&<OriginalVideos brand={brandId} mode="brand"/>}</>}
    {!choosing&&!!view?.archive?.length&&<details className="rs-check">
      <summary>კვლევის წინა ვერსიები</summary>
      {view.archive.map(item=><details key={item.revision}>
        <summary>{item.document.title} · ვერსია {item.revision}</summary>
        <Presentation document={item.document}/>
        {view.study?.status==="draft"&&enabled&&<button type="button" className="cab-tool" disabled={blocked} onClick={()=>{
          const data=new FormData()
          data.set("expected",view.token)
          data.set("revision",String(item.revision))
          void request("restore",data)
        }}>ამ კვლევის აღდგენა ხელახლა გენერაციის გარეშე</button>}
      </details>)}
      {view.study?.status==="ready"&&<p>წინა კვლევის აღსადგენად ჯერ გააუქმე მიმდინარე ვერსია. ორივე შენახული დარჩება.</p>}
    </details>}
    {!choosing && view?.undo && (!view.editor?.order || view.editor.order.state==="quote" && !view.editor.texts?.approved) && enabled && !working && !talking && !view.editor?.turns.some(t=>t.action==="apply") && <details className="rs-check" key={view.token+"undo"}>
      <summary>ერთი ნაბიჯით უკან</summary>
      <p>{{study:"გაუქმდება დაუდასტურებელი კვლევა. ბრენდის მონაცემები შენარჩუნდება.",strategy:view.strategy?.clarification?"ამ დაზუსტებას გავაუქმებთ და წინა შეთავაზებას დაგიბრუნებთ განსახილველად.":"გაუქმდება სტრატეგიის წინადადება. დადასტურებული კვლევა შენარჩუნდება.",plan:"გაუქმდება ამ კვირის სამუშაო გეგმა. დამტკიცებული სტრატეგია შენარჩუნდება.",outline:"გაუქმდება პოსტების ჩანაფიქრები. კვირის მიზანი და გეგმა შენარჩუნდება.",copy:"გაუქმდება მონახაზების ეს ვერსია. არხების შეთანხმებულ განრიგს დავუბრუნდებით."}[view.undo]}</p>
      {view.undo==="plan" && view.previousOrder ?
        <p>დაბრუნდება წინა ვერსია და მისი {view.previousOrder.posts.length} პოსტი. უკვე დახარჯული კრედიტები უცვლელი დარჩება.</p> :
        <p>გაუქმებულ პასუხს გუნდი შემდეგ ცდაში ვერ ნახავს. უკვე გაწეული ხარჯი აღრიცხვაში დარჩება. ხელახალი ცდა ცალკე იწყება.</p>}
      <button type="button" className="cab-tool" disabled={blocked} onClick={()=>{
        const fields=new FormData()
        fields.set("undo",view.undo!)
        fields.set("expected",view.token)
        void request("undo",fields)
      }}>მხოლოდ ამ ეტაპის გაუქმება</button>
    </details>}
  </div>
}

export function ResearchStudio(props: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if(props.inline)return <section className="cab-rs cab-panel rs-inline" aria-label={titles[props.tab]}>
    <Session key={props.brandId+"/"+props.tab} {...props}/>
  </section>
  return <section className="cab-rs cab-panel" aria-labelledby={id + "-title"}>
    <div className="rs-header">
      <div>
        <h2 id={id + "-title"}>{titles[props.tab]}</h2>
        <p>თითოეულ ეტაპს შენ იწყებ. აქ მომზადებული პოსტები ავტომატურად არ გამოქვეყნდება.</p>
      </div>
      <button className="cab-button" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {open ? "დახურვა" : "გახსნა"}
      </button>
    </div>
    <div id={id} hidden={!open}>
      {open && <Session key={props.brandId + "/" + props.tab} {...props} />}
    </div>
  </section>
}
