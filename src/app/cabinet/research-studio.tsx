"use client"

import { SOCIAL_CHANNEL_NAMES, isSocialChannel } from "../../core/domain/operating-policy"
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { isWeek, weekLabel } from "../../application/dashboard/model"
import type { StudioSnapshot } from "../../lib/brand/studio-model"

type Props = { brandId: string; tab: "brand" | "strategy" | "week" | "content"; enabled: boolean }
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
  start: "კვლევის დაწყება", confirm: "კვლევის დადასტურება", strategy: "სტრატეგიის მომზადება",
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

function nextAction({ study, strategy, plan, posts }: StudioSnapshot): Change | null {
  const existing = [study, strategy, plan, posts]
  if (existing.some(item => waiting(item?.status))) return null
  if (existing.some(item => item?.status === "failed")) return "retry"
  if (!study || study.status === "draft") return strategy || plan || posts ? null : "start"
  if (study.status === "ready") return "confirm"
  if (study.status !== "confirmed") return null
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
    {study.summary && <p>{study.summary}</p>}
    {study.prices > 0 && <small>წყაროებში ნაპოვნი ფასების რაოდენობა · {study.prices}. შეთავაზებამდე გადაამოწმე მოქმედი ფასები.</small>}
    {study.questions.length > 0 && <><strong>რა დაგვრჩა გასარკვევი</strong><List rows={study.questions} /></>}
  </>
  if (step === "strategy" && strategy) return <>
    {strategy.objective && <h3>{strategy.objective}</h3>}
    {strategy.rationale && <p>{strategy.rationale}</p>}
    {strategy.brief&&<><h3>კვირის მიზანი</h3><p>{strategy.brief.goal}</p>
      <strong>აუდიტორია</strong><p>{strategy.brief.audience}</p>
      <List rows={strategy.brief.byChannel.map(item=>item.channel+" · "+item.audience)}/></>}
  </>
  if (step === "plan" && plan) return <>
    {plan.objective && <h3>{plan.objective}</h3>}
    <List rows={plan.directions} />
  </>
  return posts && (posts.items.length || posts.tasks.length || posts.notes.length || posts.held) ? <Drafts posts={posts} /> : null
}

function StepResults({ view, tab }: { view: StudioSnapshot; tab: Props["tab"] }) {
  const focus = { brand: "study", strategy: "strategy", week: "plan", content: "posts" }[tab]
  const latest = [...steps].reverse().find(key => view[key])
  return <div className="rs-phases">{steps.map((step, index) => {
    const item = view[step]
    const label = <><span className="rs-number">0{index + 1}</span>{labels[step]}</>
    if (!item || waiting(item.status) || item.status === "draft") return <div key={step} className="rs-row">
      {label}<small>{item ? states[item.status] : "დასაწყები"}</small>
    </div>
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
        {!!view.study?.goals.length && <fieldset>
          <legend>რომელი მიზნების გათვალისწინება გინდა? არჩევა სურვილისამებრ შეგიძლია.</legend>
          {view.study.goals.map(g => <label key={g.id} className="rs-goal">
            <input type="checkbox" name="goal" value={g.id} />{g.title}
          </label>)}
        </fieldset>}
        <p>დადასტურებული კვლევა სტრატეგიის საფუძველი გახდება.</p>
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
function Session({ brandId, tab, enabled }: Props) {
  const [view, setView] = useState<StudioSnapshot | null>(null)
  const [pending, setPending] = useState<Command | "undo" | null>("read")
  const [error, setError] = useState("")
  const active = useRef<AbortController | null>(null)
  const request = useCallback(async (cmd: Command | "undo", fields = new FormData()) => {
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
  const working = view && steps.find(step => waiting(view[step]?.status))
  useEffect(() => {
    if (!working || pending || error) return
    const timer = setTimeout(() => void request("read"), 16_000)
    return () => clearTimeout(timer)
  }, [working, pending, error, view, request])
  const cmd = view && nextAction(view)
  return <div className="rs-session" aria-busy={!!pending}>
    <div className="rs-toolbar">
      {view && <strong>{weekLabel(view.week)} · მიმდინარე კვირა</strong>}
      <button className="cab-tool" type="button" disabled={!!pending} onClick={() => void request("read")}>
        {error ? "მდგომარეობის გადამოწმება" : "განახლება"}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div role="status">
      {pending && pending !== "read" ? "მოთხოვნა იგზავნება…" : working && !error
        ? labels[working] + " მზადდება. შეგიძლია დახურო და მოგვიანებით დაბრუნდე."
        : pending ? "იტვირთება…" : ""}
    </div>
    {view && <StepResults view={view} tab={tab} />}
    {view?.undo && enabled && !working && <details className="rs-check" key={view.token+"undo"}>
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
    {!enabled && <p>ხელოვნური ინტელექტის სერვისი დროებით მიუწვდომელია. შენახული მასალების ნახვა შეგიძლია.</p>}
    {enabled && cmd && view && <Action key={cmd + view.token} view={view} cmd={cmd} disabled={!!pending || !!error}
      send={(action, fields) => {
        if (action !== "start") fields.set("expected", view.token)
        void request(action, fields)
      }} />}
  </div>
}

export function ResearchStudio(props: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()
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
