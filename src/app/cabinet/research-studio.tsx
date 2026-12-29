"use client"

import { OriginalVideos } from "./original-videos"
import { Presentation } from "./presentation"
import { BrandMaterials } from "./brand-materials"
import { SOCIAL_CHANNEL_NAMES, SOCIAL_CHANNELS, isSocialChannel } from "../../core/domain/operating-policy"
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { isWeek, weekLabel } from "../../application/dashboard/model"
import type { StudioSnapshot } from "../../lib/brand/studio-model"

type Props = { video?:boolean; inline?: boolean; brandName?:string; brandId: string; tab: "brand" | "strategy" | "week" | "content"; enabled: boolean }
type Command = "write" | "approve" | "read" | "start" | "confirm" | "strategy" | "accept" | "week" | "posts" | "retry" | "retry-held"
type Change = Exclude<Command, "read">
const titles = {
  brand: "ბრენდის სიღრმისეული კვლევა",
  strategy: "კვლევაზე დაფუძნებული სტრატეგია",
  week: "კვლევიდან კვირის გეგმამდე",
  content: "კვირის პოსტების მონახაზები",
}
const buttons: Record<Change, string> = {
  write:"ტექსტების მომზადება", approve:"გეგმისა და ტექსტების დამტკიცება",
  start: "ბრენდის კვლევის დაწყება", confirm: "კვლევას ვადასტურებ", strategy: "სტრატეგიის მომზადება",
  accept: "ვეთანხმები სტრატეგიას", week: "კვირის დაგეგმვა", posts: "პოსტების მონახაზების მომზადება",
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

function nextAction({ study, channelStudy, strategy, plan, posts }: StudioSnapshot): Change | null {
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
  if(posts?.status==="review")return "write"
  if(posts?.status==="ready" && !posts.approved && posts.items.length && !posts.tasks.length && !posts.held)return "approve"
  if (posts?.status === "ready" && posts.held?.canRetry && posts.held.items.length) return "retry-held"
  return !posts && ["ready", "approved"].includes(plan.status) ? "posts" : null
}

function List({ rows }: { rows: string[] }) {
  return rows.length ? <ul>{rows.map((row, index) => <li key={index}>{row}</li>)}</ul> : null
}

function Drafts({ posts }: { posts: NonNullable<StudioSnapshot["posts"]> }) {
  return <>
    {posts.approved&&<p>გეგმა და ტექსტები დამტკიცებულია. გამოქვეყნების უფლება ამ მოქმედებით არ გაცემულა.</p>}
    {posts.status==="review"&&<p>არხების სპეციალისტებმა შეარჩიეს იდეები, ფორმატები და თარიღები. ქვემოთ ჩანს თითოეული არჩევანის მიზეზი. ტექსტები ჯერ არ დაგვიწერია.</p>}
    {!!posts.decisions?.length&&<details><summary>როგორ მიიღეს გუნდებმა გადაწყვეტილებები</summary><List rows={posts.decisions}/></details>}
    {posts.held && <div className="rs-check">
      <h3>გადადებულია {posts.held.items.length} ჩანაფიქრი</h3>
      <List rows={posts.held.items.map(h => (isSocialChannel(h.channel) ? SOCIAL_CHANNEL_NAMES[h.channel] + " · " : "")
        + (h.reason === "neither" ? "ორივე ვარიანტი გადასამუშავებელია." : "შესწორების შემდეგ საკითხი ისევ დასაზუსტებელია."))} />
    </div>}
    {(posts.items.length > 0 || posts.tasks.length > 0 || posts.notes.length > 0) && <div className="rs-check">
      <h3>გამოქვეყნებამდე</h3>
      {posts.tasks.length ? <List rows={posts.tasks} /> : <p>შეადარე ტექსტი წყაროს. გადაამოწმე გამოსახულების სიზუსტე და გამოყენების უფლება.</p>}
      {posts.notes.length > 0 && <><strong>რედაქტორის შენიშვნები</strong><List rows={posts.notes} /></>}
    </div>}
    {posts.items.map((item, index) => <article key={index} className="rs-draft">
      <small>{isSocialChannel(item.channel) ? SOCIAL_CHANNEL_NAMES[item.channel] : item.channel} · {item.date}</small>
      <h3>{item.title}</h3>
      {item.copy && <div className="rs-copy">{item.copy}</div>}
      {item.visual && <div className="rs-visual"><strong>ვიზუალური მასალა</strong><p>{item.visual}</p></div>}
    </article>)}
  </>
}

function Material({ view, step }: { view: StudioSnapshot; step: Step }) {
  const { study, strategy, plan, posts } = view
  if (step === "study" && study) return <>
    {study.status!=="failed"&&(study.presentation ? <Presentation document={study.presentation}/> : study.summary && <p>{study.summary}</p>)}
    {study.ownerResponses?.map((r,i)=><div className="rs-answer" key={i}><strong>{r.question}</strong><p>{r.answer}</p></div>)}
  </>
  if (step === "strategy" && strategy) return <>
    {strategy.objective && <h3>{strategy.objective}</h3>}
    {strategy.rationale && <p>{strategy.rationale}</p>}
    {strategy.advice&&<><strong>რეკომენდაცია ხარჯზე</strong><p>{strategy.advice.spend}</p>
      <strong>როდის გადავხედავთ გადაწყვეტილებას</strong><p>{strategy.advice.reviewWhen}</p></>}
    {strategy.brief&&<><h3>კვირის მიზანი</h3><p>{strategy.brief.goal}</p>
      <strong>აუდიტორია</strong><p>{strategy.brief.audience}</p>
      <List rows={strategy.brief.byChannel.map(item=>(isSocialChannel(item.channel)?SOCIAL_CHANNEL_NAMES[item.channel]:item.channel)+" · "+item.audience)}/></>}
  </>
  if (step === "plan" && plan) return <>
    {plan.objective && <h3>{plan.objective}</h3>}
    <List rows={plan.directions} />
  </>
  return posts && (posts.items.length || posts.tasks.length || posts.notes.length || posts.held) ? <Drafts posts={posts} /> : null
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
function ChannelIntake({intake, enabled, disabled, start}: {
  intake: NonNullable<StudioSnapshot["intake"]>
  enabled: boolean
  disabled: boolean
  start: () => void
}) {
  const {active, changed, previous} = intake
  const connected = active.length > 0
  return <section className="rs-intake">
    <h2>{connected ? "რომელ გვერდებს შევისწავლით?" : "რომელ გვერდებზე ვიმუშაოთ?"}</h2>
    <p>{connected
      ? "შევისწავლით დაკავშირებული გვერდების ისტორიასა და ხელმისაწვდომ შედეგებს."
      : "დააკავშირე ერთი ან რამდენიმე გვერდი, რომ გავეცნოთ შენს აუდიტორიასა და აქამდე გამოქვეყნებულ მასალებს."}
      {active.length < SOCIAL_CHANNELS.length && " დანარჩენი არხების სპეციალისტები გეტყვიან, რამდენად სჭირდება შენს ბრენდს თითოეული მათგანი და რატომ."}</p>
    <ul aria-label="სოციალური გვერდების მდგომარეობა">
      {SOCIAL_CHANNELS.map(channel => <li key={channel} className={active.includes(channel) ? "rs-connected" : undefined}>
        <strong>{SOCIAL_CHANNEL_NAMES[channel]}</strong>
        <span>{active.includes(channel) ? "დაკავშირებულია" : "დაუკავშირებელია"}</span>
      </li>)}
    </ul>
    {(changed || previous) && <p className="rs-saved">
      {changed && "კავშირები შეიცვალა. ახალი კვლევისას აქ მითითებულ გვერდებს გავითვალისწინებთ. "}
      {previous && "წინა კვლევა შენახულია."}
    </p>}
    <p>{connected
      ? "როცა ყველა სასურველ გვერდს დააკავშირებ, დაიწყე კვლევა."
      : "გვერდების დაკავშირების შემდეგ კვლევას თავად დაიწყებ."}</p>
    <div className="rs-intake-actions">
      {connected && enabled && <button className="cab-button" type="button" disabled={disabled} onClick={start}>კვლევის დაწყება</button>}
      <a href="/cabinet?tab=connections" className={connected ? "rs-manage" : "cab-button"}>
        {connected ? "კავშირების მართვა" : "გვერდების დაკავშირება"}
      </a>
    </div>
  </section>
}
function NetworkReview({study}:{study:NonNullable<StudioSnapshot["channelStudy"]>}) {
  return <section className="rs-networks">
    <h2>სოციალური არხების შეფასება</h2>
    {study.status==="failed"&&<p role="alert">არხების კვლევა შეჩერდა. დასრულებული შეფასებები შენახულია.</p>}
    {study.reports.map(row=><article key={row.channel}>
      <div className="rs-channel-title">
        <h3>{SOCIAL_CHANNEL_NAMES[row.channel]}</h3>
        <small className={row.connected ? "rs-connected" : undefined}>{row.connected ? "დაკავშირებულია" : "დაუკავშირებელია"}</small>
      </div>
      <div className="rs-channel-findings">
        <strong>{row.summary}</strong>
        <dl>
          <dt>რას ვეყრდნობით</dt><dd>{row.evidence}</dd>
          <dt>რა რჩება გასარკვევი</dt><dd>{row.unknown}</dd>
          <dt>რეკომენდაცია</dt><dd>{row.advice}</dd>
        </dl>
      </div>
    </article>)}
    {study.status==="ready"&&<>
      {study.active.length?<p>სტრატეგიას ამ არხებისთვის მოვამზადებთ — {study.active.map(k=>SOCIAL_CHANNEL_NAMES[k]).join(", ")}.</p>:
        <p>ჯერ არცერთი გვერდი არ არის დაკავშირებული. სტრატეგიისა და პოსტების მოსამზადებლად დააკავშირე ის გვერდი, რომელზეც მუშაობას გეგმავ. მის მონაცემებსაც შევისწავლით.</p>}
      <a href="/cabinet?tab=connections">{study.active.length?"კავშირების მართვა":"გვერდის დაკავშირება"} →</a>
    </>}
  </section>
}
function StepResults({ view, tab }: { view: StudioSnapshot; tab: Props["tab"] }) {
  const focus = { brand: "study", strategy: "strategy", week: "plan", content: "posts" }[tab]
  const latest = [...steps].reverse().find(key => view[key])
  return <div className="rs-phases">{steps.map((step, index) => {
    const item = view[step]
    const label = <><span className="rs-number">0{index + 1}</span>{labels[step]}</>
    if (!item || waiting(item.status) || item.status === "draft") return null
    if(step==="study" && item.status!=="failed"){
      const study=<Material step={step} view={view}/>
      return <div key="basis">
        {item.status==="ready" || focus==="study" ? study :
          <details><summary className="rs-row">დადასტურებული კვლევა</summary>{study}</details>}
        {view.channelStudy && (view.strategy ?
          <details><summary className="rs-row">არხების შეფასება</summary><NetworkReview study={view.channelStudy}/></details> :
          <NetworkReview study={view.channelStudy}/>)}
      </div>
    }
    const failed = item.status === "failed"
    const status = step === "posts" && view.posts?.held
      ? view.posts.items.length ? "ნაწილობრივ მზადაა" : "გადადებულია"
      : states[item.status] ?? "გადასახედი"
    return <details key={step + item.status} open={failed || latest === step || focus === step}>
      <summary className="rs-row">{label}<small>{status}</small></summary>
      <div className="rs-material">
        {failed && <p role="alert">{item.error || "ეს ეტაპი ვერ დასრულდა. სცადე ხელახლა."}</p>}
        <Material step={step} view={view} />
      </div>
    </details>
  })}</div>
}

function Action({ cmd, view, disabled, send }: {
  cmd: Change; view: StudioSnapshot; disabled: boolean; send: (cmd: Change, data: FormData) => void
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disabled) send(cmd, new FormData(event.currentTarget))
  }
  return <form onSubmit={submit}>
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
      {cmd === "week" && <label>ამ კვირაში რას მივაქციოთ განსაკუთრებული ყურადღება? (სურვილისამებრ)
        <textarea name="priority" rows={3} maxLength={1200} placeholder="თუ ველს ცარიელს დატოვებ, შეთანხმებულ მიზანს დავეყრდნობით." />
      </label>}
      {cmd === "posts" && <p>რედაქტორი მოამზადებს ბრიფს. კრეატიული დირექტორი და არხების სპეციალისტები შეარჩევენ იდეებს. ტექსტების მომზადებამდე განრიგს ერთად გადავხედავთ.</p>}
      {cmd==="write"&&<p>არხების სპეციალისტები ცალ-ცალკე დაწერენ ტექსტებს და მოამზადებენ დავალებებს ფოტოგრაფის, ილუსტრატორის ან ვიდეოგუნდისთვის.</p>}
      {cmd==="approve"&&<label><input type="checkbox" required name="approved" value="yes"/> გავეცანი განრიგსა და ტექსტებს. დამტკიცების შემდეგ ამ ვერსიის გაუქმება აქედან აღარ შემეძლება. ვიდეოს შექმნა და გამოქვეყნება ცალკე დასტურდება.</label>}
      {cmd === "retry-held" && <p>ხელახლა მომზადება AI-ის დამატებით გამოყენებას მოითხოვს და შეიძლება ხარჯი გამოიწვიოს. მომზადებული პოსტები უცვლელი დარჩება.</p>}
      <button className="cab-button" type="submit" disabled={disabled}>{buttons[cmd]}</button>
    </fieldset>
  </form>
}

// Mount only after an explicit open. All automatic requests are reads.
// Reject late responses when a brand or section has been replaced.
function Session({ brandId, tab, enabled, inline, brandName, video }: Props) {
  const [view, setView] = useState<StudioSnapshot | null>(null)
  const [pending, setPending] = useState<Command | "restore" | "undo" | null>("read")
  const [error, setError] = useState("")
  const active = useRef<AbortController | null>(null)
  const request = useCallback(async (cmd: Command | "restore" | "undo", fields = new FormData()) => {
    if (active.current || (cmd !== "read" && !enabled)) return
    const controller = new AbortController()
    active.current = controller
    setPending(cmd); setError("")
    fields.set("action", "studio." + cmd)
    fields.set("id", brandId)
    const timeout = setTimeout(() => controller.abort(), 45_000)
    try {
      const response = await fetch("/cabinet/brand", { method: "POST", body: fields, cache: "no-store", signal: controller.signal })
      const data = await response.json().catch(() => null)
      if (active.current !== controller) return
      if (!response.ok) {
        const fallback = response.status === 409 ? "მონაცემები შეიცვალა. ჯერ განაახლე შედეგი." :
          response.status === 403 ? "შეამოწმე ბრენდი და გამოწერის სტატუსი." : "მოთხოვნა ვერ შესრულდა."
        setError(typeof data?.message === "string" && /[ა-ჰ]/u.test(data.message) ? data.message : fallback)
        return
      }
      if (!data || !isWeek(data.week) || typeof data.token !== "string" || !steps.every(k => k in data))
        throw Error()
      setView(data)
    } catch {
      if (active.current === controller) setError(cmd === "read" ? "შედეგი ვერ ჩაიტვირთა." : "შედეგი ვერ მივიღეთ. განმეორებამდე შეამოწმე მიმდინარე მდგომარეობა.")
    } finally {
      clearTimeout(timeout)
      if (active.current === controller) {
        active.current = null
        setPending(null)
      }
    }
  }, [brandId, enabled])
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
    if (!choosing) return
    // A browser history return after linking can restore a stale intake snapshot.
    function back(event: PageTransitionEvent) {
      if (event.persisted) void request("read")
    }
    window.addEventListener("pageshow", back)
    return () => window.removeEventListener("pageshow", back)
  }, [choosing, request])
  const working = view && !choosing && (waiting(view.channelStudy?.status) ? "networks" : steps.find(step => waiting(view[step]?.status)))
  useEffect(() => {
    if (!working || pending || error) return
    const timer = setTimeout(() => void request("read"), 16_000)
    return () => clearTimeout(timer)
  }, [working, pending, error, view, request])
  const cmd = view && !choosing && nextAction(view)
  return <div className="rs-session" aria-busy={!!pending}>
    <div className="rs-toolbar">
      {!choosing && view?.plan ? <strong>{weekLabel(view.week)} · მიმდინარე კვირა</strong> :
        <strong>{brandName}{brandName&&" · "}{titles[tab]}</strong>}
      <button className="cab-tool" type="button" disabled={!!pending} onClick={() => void request("read")}>
        {error ? "მდგომარეობის გადამოწმება" : "განახლება"}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div role="status">
      {pending && pending !== "read" ? "მოთხოვნა იგზავნება…" : working && !error
        ? (working==="networks" ? "სამივე არხს ვაფასებთ" :
          working==="study" && view?.study?.stage ? stageLabels[view.study.stage]??"ბრენდს ვიკვლევთ" :
          labels[working]+" მზადდება")+(view?.study?.progress?".":". შეგიძლია მოგვიანებით დაბრუნდე.")
        : pending ? "იტვირთება…" : ""}
    </div>
    {view?.intake && <ChannelIntake intake={view.intake} enabled={enabled} disabled={!!pending || !!error}
      start={() => {
        const fields = new FormData()
        fields.set("expected", view.token)
        fields.set("language", "ka")
        void request("start", fields)
      }}/>}
    {!choosing && view?.study?.progress&&<ResearchProgress study={view.study}/>}
    {!choosing && view && <StepResults view={view} tab={tab} />}
    {!enabled && <p>ხელოვნური ინტელექტის სერვისი დროებით მიუწვდომელია. შენახული მასალების ნახვა შეგიძლია.</p>}
    {enabled && cmd && view && <Action key={cmd + view.token} view={view} cmd={cmd} disabled={!!pending || !!error}
      send={(action, fields) => {
        if (action !== "start") fields.set("expected", view.token)
        void request(action, fields)
      }} />}
    {!choosing&&inline&&tab==="brand"&&view?.study&&["ready","confirmed"].includes(view.study.status)&&<><BrandMaterials brand={brandId}/>{video&&<OriginalVideos brand={brandId} mode="brand"/>}</>}
    {!choosing&&!!view?.archive?.length&&<details className="rs-check">
      <summary>კვლევის წინა ვერსიები</summary>
      {view.archive.map(item=><details key={item.revision}>
        <summary>{item.document.title} · ვერსია {item.revision}</summary>
        <Presentation document={item.document}/>
        {view.study?.status==="draft"&&enabled&&<button type="button" className="cab-tool" disabled={!!pending||!!error} onClick={()=>{
          const data=new FormData()
          data.set("expected",view.token)
          data.set("revision",String(item.revision))
          void request("restore",data)
        }}>ამ კვლევის აღდგენა ხელახლა გენერაციის გარეშე</button>}
      </details>)}
      {view.study?.status==="ready"&&<p>წინა კვლევის აღსადგენად ჯერ გააუქმე მიმდინარე ვერსია. ორივე შენახული დარჩება.</p>}
    </details>}
    {!choosing && view?.undo && enabled && !working && <details className="rs-check" key={view.token+"undo"}>
      <summary>ერთი ნაბიჯით უკან</summary>
      <p>{{study:"გაუქმდება დაუდასტურებელი კვლევა. ბრენდის მონაცემები შენარჩუნდება.",strategy:"გაუქმდება სტრატეგიის წინადადება. დადასტურებული კვლევა შენარჩუნდება.",plan:"გაუქმდება ამ კვირის სამუშაო გეგმა. დამტკიცებული სტრატეგია შენარჩუნდება.",outline:"გაუქმდება არხების მონახაზები. კვირის მიზანი და გეგმა შენარჩუნდება.",copy:"გაუქმდება ტექსტების ეს ვერსია. არხების შეთანხმებულ განრიგს დავუბრუნდებით."}[view.undo]}</p>
      <p>გაუქმებულ პასუხს გუნდი შემდეგ ცდაში ვერ ნახავს. უკვე გაწეული ხარჯი აღრიცხვაში დარჩება. ხელახალი ცდა ცალკე იწყება.</p>
      <button type="button" className="cab-tool" disabled={!!pending||!!error} onClick={()=>{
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
