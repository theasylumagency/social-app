"use client"

import { useEffect, useState, type MouseEvent, type ReactNode } from "react"
import {
  SUBSCRIPTION_PLANS, MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_ANNUAL_GEL,
  IMAGE_CREDITS, VIDEO_10S_CREDITS,
} from "../../application/subscriptions/catalog.mjs"

// Both totals come from the server, in tetri. For an upgrade they are the
// pro-rated difference, not the price of a new membership.
export type PlanOption = {
  plan: string; name: string; period: string; extra: number; seats: number
  credits: number; full: number; amount: number; current: string; disabled: boolean
}
type Props = {
  actor: string
  available?: boolean
  choices: PlanOption[]
  brand: string
  period: string
  extra: number
  plan?: string
  issue: string
  active: { name: string; seats: number; credits: number; end: string } | null
  pending: { id: string; amount: number; name: string; seats: number } | null
  discount: boolean
}
const gel = (tetri: number) => (tetri / 100).toFixed(tetri % 100 ? 2 : 0).replace(".", ",") + " ₾"
const fee = (q: PlanOption) => q.period === "year" ? "12 თვე" : "1 თვე"
const url = (q: PlanOption) => "/cabinet?tab=subscription&plan=" + q.plan +
  "&period=" + q.period + "&extra=" + q.extra + "#plans"
const problems: Record<string,string> = {
  bank: "გადახდის გვერდი ვერ გაიხსნა. შენი არჩევანი შენარჩუნებულია.",
  changed: "შეთავაზება შეიცვალა. გადახდამდე გადაამოწმე თანხა და პირობები.",
  failed: "გადახდა ვერ დასრულდა. შეგიძლია ხელახლა სცადო.",
  pending: "გადახდის დადასტურებას ველოდებით.",
}

function Payment({children, label}: {children: ReactNode; label: string}) {
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    const reset = () => setLeaving(false)
    window.addEventListener("pageshow", reset)
    return () => window.removeEventListener("pageshow", reset)
  }, [])
  return <form method="post" action="/sandbox/pay" onSubmit={e => {
    if (leaving) e.preventDefault()
    setLeaving(true)
  }}>
    {children}
    <button type="submit" className="cab-button" disabled={leaving} aria-busy={leaving}>
      {leaving ? "გთხოვ, მოიცადე…" : label}
    </button>
  </form>
}

function Picker({actor, choices, period, extra, plan, active, discount, available:canPay=true}: Props) {
  const [pick, setPick] = useState({period, plan: plan || (extra ? "studio" : "solo"), extra})
  const options = choices.filter(c => c.period === pick.period)
  const available = options.length ? options : choices
  const studio = available.filter(c => c.plan === "studio")
  const manager = studio.find(c => c.extra === pick.extra && !c.disabled)
    ?? studio.find(c => !c.disabled) ?? studio[0]
  const cards = [available.find(c => c.plan === "solo"), manager, available.find(c => c.plan === "agency")]
    .filter((c): c is PlanOption => !!c)
  const q = cards.find(c => c.plan === pick.plan && !c.disabled) ?? cards.find(c => !c.disabled)
  if (!q) return <p role="status">ამ ეტაპზე სხვა ტარიფი ხელმისაწვდომი არ არის.</p>

  // Plain links also work before hydration or without JS. A single quote
  // supplies the selection, visible total and POST fields in the same render.
  function select(target: PlanOption, same: boolean, children: ReactNode, label?: string) {
    if (target.disabled) return <span className="bp-option" aria-disabled="true">{children}</span>
    function choose(e: MouseEvent<HTMLAnchorElement>) {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      setPick({plan: target.plan, period: target.period,
        extra: target.plan === "studio" ? target.extra : pick.extra})
      window.history.replaceState(null, "", url(target))
    }
    return <a className="bp-option" href={url(target)} onClick={choose}
      aria-current={same ? "true" : undefined} aria-label={label}>{children}</a>
  }
  const yearly = q.period === "year"
  const base = SUBSCRIPTION_PLANS.studio
  return <>
    {!active && <div className="bp-period">
      <nav aria-label="გადახდის პერიოდი">{["month","year"].map(t => {
        const to = choices.find(c => c.period === t && c.plan === q.plan && c.extra === q.extra)
        return to && <div key={t}>{select(to, t === q.period, t === "month" ? "თვიური" : "წლიური")}</div>
      })}</nav>
      <span>წლიური პაკეტი · 12 თვე 10 თვის ფასად</span>
    </div>}
    <div className="bp-grid">
      <nav className="bp-options" aria-label={active ? "პერიოდის ბოლომდე გადასახდელი სხვაობა" : "პაკეტები"}>
        {cards.map(c => <div key={c.plan}>{select(c, c.plan === q.plan, <>
          <span><strong>{c.name}</strong>
            <small>{c.seats === 1 ? "1 ბრენდი" : c.seats+" ბრენდამდე"} · {c.credits} კრედიტი თვეში</small>
          </span>
          <b>{gel(c.amount)}</b>
        </>)}</div>)}
      </nav>
      <section className="bp-invoice" aria-label="შეკვეთა">
        <div className="bp-row">
          <h2>{q.name}</h2>
          <span>{active ? "ვადის ბოლომდე" : fee(q)}</span>
        </div>
        {q.plan === "studio" && <div className="bp-quantity">
          <span>ბრენდების რაოდენობა</span>
          <nav aria-label="ბრენდების რაოდენობა">
            {studio.map(c => <div key={c.extra}>{select(c, c.extra === q.extra, c.seats, c.seats+" ბრენდი")}</div>)}
          </nav>
        </div>}
        <div aria-live="polite" aria-atomic="true" className="bp-summary">
          <p>{q.seats} {q.seats === 1 ? "ბრენდი" : "ბრენდამდე"} · {q.credits} კრედიტი თვეში</p>
          {active ? <small>გადაიხდი მხოლოდ სხვაობას დარჩენილი პერიოდისთვის. ვადა უცვლელია.</small>
            : q.plan === "studio" && q.extra > 0 && <small>
              {base.brandLimit} ადგილი · {yearly ? base.annualPriceGel : base.monthlyPriceGel} ₾
              {" + "}{q.extra} დამატებითი ადგილი × {yearly ? MANAGER_EXTRA_ANNUAL_GEL : MANAGER_EXTRA_MONTHLY_GEL} ₾
            </small>}
          {discount && <div className="bp-row bp-discount">
            <span>{active ? "სხვაობა" : "სტანდარტული ფასი"} <s>{gel(q.full)}</s></span>
            <strong>99% ფასდაკლება</strong>
          </div>}
          <div className="bp-row bp-total"><span>გადასახდელი</span><strong>{gel(q.amount)}</strong></div>
        </div>
        <small>თანხა ბარათიდან ერთჯერადად ჩამოგეჭრება. ავტომატური განახლება გამორთულია.</small>
        {canPay?<Payment label="გადახდა">
          <input type="hidden" name="kind" value="bank" />
          <input type="hidden" name="actor" value={actor} />
          <input type="hidden" name="plan" value={q.plan} />
          <input type="hidden" name="period" value={q.period} />
          <input type="hidden" name="extra" value={q.extra} />
          <input type="hidden" name="amount" value={q.amount} />
          <input type="hidden" name="current" value={q.current} />
        </Payment>:<p role="status">გადახდა დროებით მიუწვდომელია. სცადე მოგვიანებით.</p>}
      </section>
    </div>
    <details className="bp-help">
      <summary>რას ნიშნავს {q.credits} კრედიტი?</summary>
      <p>ერთი ილუსტრაცია {IMAGE_CREDITS} კრედიტს ხარჯავს, 10-წამიანი ვიდეო — {VIDEO_10S_CREDITS}-ს.
        მაგალითად, თვეში შეგვიძლია შევქმნათ {Math.floor(q.credits / IMAGE_CREDITS)} ილუსტრაცია
        ან 10 ასეთი ვიდეო და {Math.floor((q.credits - 10 * VIDEO_10S_CREDITS) / IMAGE_CREDITS)} ილუსტრაცია.</p>
      <p>პოსტების რაოდენობას მიზნის მიხედვით განვსაზღვრავთ. ტექსტის მომზადება კრედიტებს არ ხარჯავს.
        პაკეტის კრედიტები ყველა ბრენდისთვის საერთოა და ყოველთვე ახლდება.
        გამოუყენებელი ნაწილი შემდეგ თვეში არ გადადის. ცალკე შეძენილი კრედიტები ინახება.</p>
    </details>
  </>
}

export function BogPlans(props: Props) {
  const {active, pending, issue, brand, choices} = props
  const problem = Object.hasOwn(problems, issue) ? problems[issue] : undefined
  return <section id="plans" className="bp-plans">
    <header>
      <span className="cab-tag">UNDA Social{brand && " · "+brand}</span>
      <h1>{pending ? "დაუსრულებელი გადახდა" : active ? "მიმდინარე პაკეტი" : "აირჩიე პაკეტი"}</h1>
      {!active && !pending && <p>გვერდების დაკავშირების შემდეგ შევისწავლით შენს აუდიტორიას,
        შევიმუშავებთ სტრატეგიას და მოვამზადებთ კვირის გეგმასა და პოსტებს.</p>}
    </header>
    {problem && <p className="cab-alert" role="alert">{problem}</p>}
    {pending ? <div className="bp-invoice bp-state">
      <h2>{pending.name} · {pending.seats} ადგილი · {gel(pending.amount)}</h2>
      <p>თუ გადახდა უკვე დაადასტურე, შეამოწმე სტატუსი.</p>
      <a href={"/payment/bog/"+encodeURIComponent(pending.id)}>სტატუსის შემოწმება</a>
      <Payment label="გადახდის გაგრძელება">
        <input type="hidden" name="kind" value="resume" />
        <input type="hidden" name="actor" value={props.actor} />
        <input type="hidden" name="id" value={pending.id} />
      </Payment>
    </div> : active ? <>
      <div className="bp-invoice bp-state">
        {issue === "paid" && <p className="cab-notice" role="status">გადახდა დადასტურებულია.</p>}
        <h2>{active.name} · {active.seats} ადგილი · {active.credits} კრედიტი თვეში</h2>
        <p>ვადის ბოლო დღე · {active.end}. ავტომატური განახლება გამორთულია.</p>
        <a href="/cabinet?tab=brand">ბრენდების მართვა →</a>
      </div>
      {choices.length > 0 && <details className="bp-help" id="manager-seats" open={!!props.plan || props.extra > 0 || !!problem}>
        <summary>დამატებითი ადგილები და პაკეტის გაზრდა</summary>
        <Picker {...props} />
      </details>}
    </> : <Picker {...props} />}
    <a className="bp-terms" href="/refunds">გაუქმება და თანხის დაბრუნება</a>
  </section>
}
