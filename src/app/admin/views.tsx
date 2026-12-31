import Link from "next/link"
import { ImageCosts } from "./image-costs"
import type { ImageSummary } from "../../application/admin-console/image-costs"
import type { ReactNode } from "react"
import {
  CLIENT_COST_LIMIT_USD, monthlyGel, NO_OWNER, planName, requestLabels, requestStatusLabels, segmentLabels, stageLabels,
  type CostSummary, type Month, type Segment, type Stage, type TodayItem,
} from "../../application/admin-console/model"
import { studyStage, type DayFacts, type LogEntry, type MonthCosts, type Order, type Person, type PersonDetail } from "../../infrastructure/postgres/admin-console-store"

type Rate = { rate: number; date: string } | null
const zone = "Asia/Tbilisi"
const day = (value: string) => new Date(value).toLocaleDateString("ka-GE", { timeZone: zone, day: "numeric", month: "long", year: "numeric" })
const moment = (value: string) => new Date(value).toLocaleString("ka-GE", { timeZone: zone, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })
const monthName = (key: string) => new Date(key + "-15T00:00:00Z").toLocaleDateString("ka-GE", { timeZone: "UTC", month: "long", year: "numeric" })
const usd = (value: number) => "$" + (value > 0 && value < 0.01 ? "0.01-ზე ნაკლები" : value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
const gel = (value: number) => value.toLocaleString("ka-GE", { maximumFractionDigits: value % 1 ? 2 : 0 }) + "\u00a0₾"
const number = (value: number) => value.toLocaleString("ka-GE")
const percent = (part: number, whole: number) => whole > 0 ? Math.round(part / whole * 100) + "%" : "—"
const personLink = (id: string) => "/admin/people/" + encodeURIComponent(id)
const periodName = (period: string | null) => period === "year" ? "წლიური" : period === "month" ? "თვიური" : ""

function ago(value: string) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(value)) / 60_000))
  if (minutes < 60) return minutes < 2 ? "ახლახან" : minutes + " წუთის წინ"
  const hours = Math.round(minutes / 60)
  return hours < 36 ? hours + " საათის წინ" : Math.round(hours / 24) + " დღის წინ"
}
const Time = ({ value }: { value: string }) => <time dateTime={value} title={moment(value)}>{ago(value)}</time>
const Head = ({ title, children }: { title: string; children?: ReactNode }) => <header className="adm-head"><h1>{title}</h1>{children}</header>
const Testing = () => <p className="adm-test">სატესტო შეკვეთების თანხები შემოსავალში არ შედის.</p>

// ---- Today ------------------------------------------------------------------

const kinds: Record<TodayItem["kind"], string> = { request: "მოთხოვნა", refund: "დაბრუნება", payment: "გადახდა", study: "კვლევა", work: "სამუშაო", publish: "პუბლიკაცია", cost: "ხარჯი" }

function Act({ action, target, children, main }: { action: string; target: string; children: ReactNode; main?: boolean }) {
  return <form action="/admin/action" method="post">
    <input type="hidden" name="target" value={target} />
    <button name="action" value={action} className={main ? "adm-button" : "adm-button adm-plain"}>{children}</button>
  </form>
}
function Confirm({ label, text, children }: { label: string; text: string; children: ReactNode }) {
  return <details className="adm-confirm"><summary>{label}</summary><div><p>{text}</p>{children}</div></details>
}
function Actions({ item }: { item: TodayItem }) {
  if (item.event) return <Act action="payment.reviewed" target={item.event} main>გადავამოწმე</Act>
  if (!item.request) return null
  const { id, status } = item.request
  return <>
    {status === "pending" ? <Act action="request.start" target={id} main>მუშაობის დაწყება</Act>
      : <Confirm label="დასრულდა" text="კლიენტი კაბინეტში ნახავს, რომ სამუშაო ჩაბარებულია. მონიშნე მხოლოდ ჩაბარების შემდეგ.">
        <Act action="request.complete" target={id} main>დიახ, ჩაბარებულია</Act></Confirm>}
    <Confirm label="დახურვა" text="მოთხოვნა შეუსრულებლად დაიხურება და კლიენტს ახლის გაგზავნა შეეძლება.">
      <Act action="request.close" target={id}>დიახ, დაიხუროს</Act></Confirm>
  </>
}
export function TodayList({ items, link = true }: { items: TodayItem[]; link?: boolean }) {
  return <ul className="adm-items">{items.map(item => <li key={item.key} data-kind={item.kind}>
    <div className="adm-meta"><span>{kinds[item.kind]}</span>{item.kind !== "cost" && <Time value={item.since} />}</div>
    <h2>{item.title}</h2>
    <p>{link && item.ownerId ? <Link href={personLink(item.ownerId)}>{item.person}</Link> : item.person}{item.detail && <> · {item.detail}</>}</p>
    {item.note && <blockquote>{item.note}</blockquote>}
    {item.key.startsWith("offer-") && <Link href={"/admin/offers?show=check#" + item.key}>შეთავაზების გადამოწმება →</Link>}
    {(item.request || item.event) && <div className="adm-actions"><Actions item={item} /></div>}
  </li>)}</ul>
}

export function TodayView({ items, facts, saved, changed, pendingOffers = 0 }: { items: TodayItem[]; facts: DayFacts; saved: boolean; changed: boolean; pendingOffers?: number }) {
  const open = items.filter(i => i.request?.status !== "working"), working = items.filter(i => i.request?.status === "working")
  const waiting = open.length + pendingOffers
  return <>
    <Head title={waiting ? `გადასახედია ${waiting} საქმე` : "გადასახედი არაფერია"}>
      <p>{new Date().toLocaleDateString("ka-GE", { timeZone: zone, weekday: "long", day: "numeric", month: "long" })}</p>
      <Link href="/admin/offers">პერსონალური შეთავაზებები</Link>
    </Head>
    {saved && <p role="status" className="cab-notice">ცვლილება შენახულია.</p>}
    {changed && <p role="alert" className="cab-alert">ეს საქმე უკვე შეცვლილია, შესაძლოა კლიენტმა გააუქმა. ქვემოთ ახალი მდგომარეობაა.</p>}
    <div className="adm-split">
      <div>
        {pendingOffers > 0 && <p className="cab-notice"><Link href="/admin/offers?show=claimed">მიმღების დადასტურებას ელოდება {pendingOffers} შეთავაზება →</Link></p>}
        {open.length ? <TodayList items={open} /> : !waiting && <p className="adm-quiet">აქ საქმე მხოლოდ მაშინ გამოჩნდება, როცა ადამიანი დასჭირდება.</p>}
        {!!working.length && <section className="adm-block"><h2 className="adm-label">მიმდინარეობს</h2><TodayList items={working} /></section>}
      </div>
      <aside>
        <h2 className="adm-label">ბოლო 24 საათი</h2>
        <dl className="adm-facts">
          <div><dt>რეგისტრაცია</dt><dd>{facts.registered}</dd></div>
          <div><dt>დასრულებული კვლევა</dt><dd>{facts.studies}</dd></div>
          <div><dt>გადახდა საქართველოს ბანკით</dt><dd>{facts.payments}</dd></div>
          <div><dt>მოდელების ხარჯი</dt><dd>{usd(facts.usd)}</dd></div>
        </dl>
      </aside>
    </div>
  </>
}

// ---- People -------------------------------------------------------------------

const filters: { key: string; label: string; has: Segment[] }[] = [
  { key: "", label: "ყველა", has: [] },
  { key: "new", label: "კვლევამდე", has: ["unverified", "registered", "studying", "studyFailed"] },
  { key: "studied", label: "კვლევა აქვს", has: ["studied"] },
  { key: "paying", label: "გამოწერა აქვს", has: ["paying", "refund"] },
  { key: "former", label: "წავიდა", has: ["former"] },
]
const planSource = (p: Person) => p.source === "bog" ? "პერსონალური შეთავაზება" : p.source === "grant" ? "უფასო წვდომა" : periodName(p.period) + " · სატესტო"
const SegmentTag = ({ value }: { value: Segment }) => <span className="adm-tag" data-segment={value}>{segmentLabels[value]}</span>

export function PeopleView({ people, search, filter, stats }: { people: Person[]; search: string; filter: string; stats: boolean }) {
  const active = filters.find(f => f.key === filter) ?? filters[0]!
  const needle = search.trim().toLocaleLowerCase("ka-GE")
  const found = needle ? people.filter(p => [p.name, p.email, ...p.brands].some(v => v.toLocaleLowerCase("ka-GE").includes(needle))) : people
  const shown = active.has.length ? found.filter(p => active.has.includes(p.segment)) : found
  const href = (key: string) => "/admin/people" + (key || needle ? "?" + new URLSearchParams({ ...(key ? { show: key } : {}), ...(needle ? { q: search.trim() } : {}) }) : "")
  return <>
    <Head title="ადამიანები"><p>{number(people.length)} ანგარიში</p></Head>
    <div className="adm-tools">
      <nav aria-label="ფილტრი" className="adm-chips">{filters.map(f => <Link key={f.key} href={href(f.key)} aria-current={f === active ? "page" : undefined}>
        {f.label} <span>{f.has.length ? found.filter(p => f.has.includes(p.segment)).length : found.length}</span></Link>)}</nav>
      <form action="/admin/people" role="search">{active.key && <input type="hidden" name="show" value={active.key} />}
        <input type="search" name="q" defaultValue={search} placeholder="სახელი, ელფოსტა ან ბრენდი" aria-label="ძებნა" /><button className="adm-button adm-plain">ძებნა</button></form>
    </div>
    {shown.length ? <table className="adm-table">
      <thead><tr><th scope="col">ადამიანი</th><th scope="col">სად არის</th><th scope="col">ბრენდი</th><th scope="col">ბოლოს შემოვიდა</th><th scope="col" className="num">ხარჯი ამ თვეში</th></tr></thead>
      <tbody>{shown.map(p => <tr key={p.id}>
        <th scope="row"><Link href={personLink(p.id)}>{p.name}</Link><small>{p.email}</small></th>
        <td><SegmentTag value={p.segment} />{p.plan && <small>{planName(p.plan)}, {planSource(p)}</small>}</td>
        <td data-label="ბრენდი" data-none={!p.brands.length || undefined}>{p.brands.join(", ") || "—"}</td>
        <td data-label="ბოლოს შემოვიდა" data-none={!p.lastSeenAt || undefined}>{p.lastSeenAt ? <Time value={p.lastSeenAt} /> : "—"}</td>
        <td data-label="ხარჯი ამ თვეში" className="num"><Cost value={p.monthUsd} /></td>
      </tr>)}</tbody>
    </table> : <p className="adm-quiet">ასეთი ანგარიში ვერ მოიძებნა.</p>}
    {stats && <Link href="/cabinet?tab=study-stats" prefetch={false} className="adm-more">უფასო კვლევების სტატისტიკა →</Link>}
  </>
}
function Cost({ value }: { value: number }) {
  return value > CLIENT_COST_LIMIT_USD ? <strong className="adm-over" title={`თვიური ზღვარი $${CLIENT_COST_LIMIT_USD}`}>{usd(value)}<span className="adm-sr"> ზღვარს გადასცდა</span></strong> : <>{usd(value)}</>
}

const work: Record<string, string> = { queued: "რიგშია", running: "მზადდება", ready: "მზადაა", failed: "ჩავარდა", approved: "დამტკიცებულია", proposed: "შეთავაზებულია",
  changesRequested: "ცვლილება მოითხოვა", superseded: "შეიცვალა ახლით" }
const failures: Record<string, string> = { technical: "ტექნიკური შეფერხება", busy: "სერვისი გადატვირთული იყო", unavailable: "საიტი ვერ გაიხსნა", insufficient: "ინფორმაცია არ ეყო" }

export function PersonView({ detail: d, items, rate, testing }: { detail: PersonDetail; items: TodayItem[]; rate: Rate; testing: boolean }) {
  const p = d.person, first = [...d.orders].reverse().find(o => o.cycleStart && o.source === "bog")
  const monthly = p.plan && p.period ? monthlyGel(p.plan, p.period) : null
  const steps: { name: string; done: boolean; text: string }[] = [
    { name: "რეგისტრაცია", done: true, text: day(p.joinedAt) + (p.segment === "unverified" ? ", ელფოსტა დასადასტურებელია" : "") },
    { name: "უფასო კვლევა", done: d.study?.status === "ready", text: !d.study ? "არ დაუწყია" : d.study.status === "ready" ? day(d.study.finishedAt!)
      : d.study.status === "failed" || d.study.stale ? `${failures[d.study.error] ?? "შეწყდა"}, ეტაპი: ${studyStage(d.study.stage)}` : `მიდის: ${studyStage(d.study.stage)}` },
    { name: "გადახდა", done: !!first, text: first ? `${day(first.cycleStart!)}, ${planName(first.plan)}` : "არ გადაუხდია" },
  ]
  return <>
    <Link href="/admin/people" className="adm-more">← ადამიანები</Link>
    <Head title={p.name}><p><a href={"mailto:" + p.email}>{p.email}</a></p><SegmentTag value={p.segment} />
      <Link prefetch={false} href={"/admin/offers?person=" + encodeURIComponent(p.id) + "#create"}>პერსონალური შეთავაზების შექმნა</Link></Head>
    <ol className="adm-steps">{steps.map(s => <li key={s.name} data-done={s.done}><strong>{s.name}</strong><span>{s.text}</span></li>)}</ol>
    {!!items.length && <section className="adm-block"><h2 className="adm-label">გადასახედი</h2><TodayList items={items} link={false} /></section>}

    <section className="adm-block"><h2>ხარჯი</h2>
      <p className="adm-lead">ამ თვეში <Cost value={p.monthUsd} />, სულ {usd(p.totalUsd)}.
        {monthly !== null && rate ? ` ამ თვის ხარჯი გამოწერის თვიური ფასის ${percent(p.monthUsd * rate.rate, monthly)}-ია.` : ""}
        {p.monthUsd > CLIENT_COST_LIMIT_USD ? ` ზღვარი $${CLIENT_COST_LIMIT_USD}-ია.` : ""}</p>
      {d.costs.calls ? <div className="adm-columns">
        <div><h3>რაში დაიხარჯა</h3><Bars rows={d.costs.byStage.map(s => ({ ...s, name: stageLabels[s.key as Stage] }))} /></div>
        <div><h3>თვეების მიხედვით</h3><Bars rows={d.months.slice(0, 6).map(m => ({ key: m.key, name: monthName(m.key), usd: m.usd }))} /></div>
      </div> : <p className="adm-quiet">მოდელები ჯერ არ გამოუყენებია.</p>}
      <Gaps costs={d.costs} />
    </section>

    <section className="adm-block"><h2>ბრენდები</h2>{d.brands.length ? <table className="adm-table">
      <thead><tr><th scope="col">ბრენდი</th><th scope="col">სტრატეგია</th><th scope="col">კვირის გეგმა</th><th scope="col">პოსტები</th><th scope="col" className="num">ხარჯი სულ</th></tr></thead>
      <tbody>{d.brands.map(b => <tr key={b.id}><th scope="row">{b.name}<small>{[b.archived && "არქივი", b.website.replace(/^https?:\/\//, "").replace(/\/$/, "")].filter(Boolean).join(" · ")}</small></th>
        {([["სტრატეგია", b.strategy], ["კვირის გეგმა", b.week], ["პოსტები", b.posts]] as const).map(([label, state]) => <td key={label} data-label={label} data-bad={state === "failed" || undefined}>{state ? work[state] ?? state : "—"}</td>)}
        <td className="num" data-label="ხარჯი სულ">{usd(b.usd)}</td></tr>)}</tbody></table> : <p className="adm-quiet">ბრენდი ჯერ არ დაუმატებია.</p>}
      {!!d.connections.length && <p>კავშირები: {d.connections.map(c => `${c.channel[0]!.toUpperCase() + c.channel.slice(1)}${c.name ? ` (${c.name})` : ""}, ${c.status === "connected" ? (c.canPublish ? "მუშაობს" : "გამოქვეყნების უფლება აკლია") : "გათიშულია"}`).join("; ")}.</p>}
      {d.publishing.published + d.publishing.failed + d.publishing.unresolved > 0 && <p>პოსტები: გამოქვეყნდა {d.publishing.published}, ჩავარდა {d.publishing.failed}, შედეგი უცნობია {d.publishing.unresolved}.</p>}
    </section>

    <section className="adm-block"><h2>გადახდები და წვდომა</h2>{testing && d.orders.some(o => o.source === "test") && <Testing />}
      {d.orders.length ? <Orders orders={d.orders} /> : <p className="adm-quiet">შეკვეთა ჯერ არ აქვს.</p>}</section>
    {!!d.requests.length && <section className="adm-block"><h2>მოთხოვნები</h2><ul className="adm-plainlist">{d.requests.map(r => <li key={r.id}>
      <strong>{requestLabels[r.kind]}</strong> · {r.brand} · {requestStatusLabels[r.status]} · {day(r.createdAt)}{r.note && <blockquote>{r.note}</blockquote>}</li>)}</ul></section>}
  </>
}

// ---- Money ---------------------------------------------------------------------

function orderState(o: Order) {
  if (o.refundedAt) return "თანხა დაბრუნდა"
  if (o.refundRequestedAt) return "დაბრუნებას ელოდება"
  if (o.state === "approved") return o.current ? "მოქმედია" : "დასრულდა"
  return { created: "გადახდა არ დაუსრულებია", processing: "მუშავდება", declined: "უარყოფილია", expired: "ვადა გაუვიდა", reversed: "გაუქმდა" }[o.state]
}
function Orders({ orders, person }: { orders: Order[]; person?: boolean }) {
  return <table className="adm-table"><thead><tr>{person && <th scope="col">ადამიანი</th>}<th scope="col">თარიღი</th><th scope="col">ტარიფი</th><th scope="col">მდგომარეობა</th><th scope="col" className="num">თანხა</th></tr></thead>
    <tbody>{orders.map(o => <tr key={o.id}>{person && <th scope="row"><Link href={personLink(o.ownerId)}>{o.person}</Link></th>}
      <td data-label="თარიღი">{day(o.createdAt)}</td><td data-label="ტარიფი">{planName(o.plan)}, {periodName(o.period)}{o.renewal && <small>განახლება</small>}</td>
      <td data-label="მდგომარეობა">{orderState(o)}</td><td data-label="თანხა" className="num">{gel(o.amountGel)}</td></tr>)}</tbody></table>
}
const within = (date: string, days: number) => Date.parse(date) < Date.now() + days * 86_400_000
export function MoneyView({ current, recent, testOrders, testing, testCredits }: {
  current: Order[]; recent: Order[]; testOrders: Order[]; testing: boolean
  testCredits?: { orders: number; automatic: number; quantity: string; amount: string }
}) {
  const live = current.filter(o => o.source !== "test")
  const paid = live.filter(o => o.source === "bog" && !o.refundRequestedAt)
  const ending = live.filter(o => !o.refundRequestedAt && within(o.cycleEnd!, 14))
  const activeTests = current.filter(o => o.source === "test")
  return <>
    <Head title="ფული"><Link href="/admin/offers">პერსონალური შეთავაზებების მართვა →</Link></Head>
    <dl className="adm-figures">
      <div><dt>მოქმედი ფასიანი პაკეტი</dt><dd>{paid.length}</dd><small>დაბრუნების მოთხოვნების გარეშე</small></div>
      <div><dt>ამ პაკეტებში გადახდილი თანხა</dt><dd>{gel(paid.reduce((sum, o) => sum + Math.round(o.amountGel * 100), 0) / 100)}</dd>
        <small>სრული ვადისთვის, ერთჯერადად</small></div>
      <div><dt>მოქმედი უფასო პაკეტი</dt><dd>{live.filter(o => o.source === "grant").length}</dd></div>
      <div><dt>14 დღეში იწურება</dt><dd>{ending.length}</dd></div>
    </dl>
    <section className="adm-block"><h2>მოქმედი პაკეტები</h2>{live.length ? <Orders orders={live} person />
      : <p className="adm-quiet">მოქმედი პაკეტი არ არის.</p>}</section>
    <section className="adm-block"><h2>ბოლო აქტივაციები</h2>{recent.length ? <Orders orders={recent} person /> : <p className="adm-quiet">ჩანაწერები ჯერ არ არის.</p>}</section>
    {(testing || testOrders.length > 0 || !!testCredits?.orders) && <details className="adm-offer-create">
      <summary>სატესტო შეკვეთები · მოქმედია {activeTests.length}</summary>
      <Testing />
      {!!testCredits?.orders && <section className="adm-block"><h2>სატესტო კრედიტები · სულ</h2>
        <p>{number(Number(testCredits.quantity))} კრედიტი · {number(testCredits.orders)} შევსება, მათგან {number(testCredits.automatic)} ავტომატური</p>
        <p>სატესტო თანხა {gel(Number(testCredits.amount) / 100)} · მიღებული შემოსავალი 0 ₾</p>
      </section>}
      {activeTests.length > 0 && <section className="adm-block"><h2>მოქმედი სატესტო პაკეტები</h2><Orders orders={activeTests} person /></section>}
      {testOrders.length > 0 && <section className="adm-block"><h2>ბოლო სატესტო შეკვეთები</h2><Orders orders={testOrders} person /></section>}
    </details>}
  </>
}

// ---- Costs ------------------------------------------------------------------------

function measuredUsd(row: { usd: number; calls?: number; missingCalls?: number }) {
  if (!row.missingCalls) return usd(row.usd)
  return row.missingCalls === row.calls ? "უცნობია" : "≥ " + usd(row.usd)
}
function Bars({ rows }: { rows: { key: string; name: string; usd: number; calls?: number; missingCalls?: number }[] }) {
  const top = Math.max(...rows.map(r => r.usd), 0)
  return <ul className="adm-bars">{rows.map(r => <li key={r.key} title={r.calls === undefined ? undefined : number(r.calls) + " გამოძახება"}>
    <span>{r.name}</span><strong>{measuredUsd(r)}</strong><i aria-hidden="true" style={{ width: top ? Math.max(r.usd / top * 100, r.usd ? 0.6 : 0) + "%" : 0 }} /></li>)}</ul>
}
function Gaps({ costs }: { costs: CostSummary }) {
  if (!costs.unpriced.length && !costs.unmeteredCalls) return null
  return <div className="adm-gaps">
    {costs.unpriced.map(m => <p key={m.model} role="alert"><strong>{m.model}</strong> · {number(m.calls)} გამოძახების ხარჯი ვერ გამოვთვალეთ. ეს თანხა ჯამში არ შედის.</p>)}
    {!!costs.unmeteredCalls && <p>{number(costs.unmeteredCalls)} გამოძახების მონაცემები პროვაიდერმა არ დააბრუნა. რეალური ხარჯი შეიძლება მეტი იყოს.</p>}
  </div>
}
function DayChart({ month, costs }: { month: Month; costs: CostSummary }) {
  const values = new Map(costs.byDay.map(d => [d.key, d])), top = Math.max(...costs.byDay.map(d => d.usd), 0)
  const days = Array.from({ length: month.days }, (_, i) => { const key = `${month.key}-${String(i + 1).padStart(2, "0")}`; return { key, n: i + 1, usd: values.get(key)?.usd ?? 0, calls: values.get(key)?.calls ?? 0, missingCalls: values.get(key)?.missingCalls ?? 0 } })
  const name = new Date(month.key + "-15T00:00:00Z").toLocaleDateString("ka-GE", { timeZone: "UTC", month: "long" })
  const peak = days.find(d => d.usd === top && top > 0)
  return <figure className="adm-chart"><figcaption>ხარჯი დღეების მიხედვით{peak && <span>ყველაზე მეტი {peak.n} რიცხვში: {usd(peak.usd)}</span>}</figcaption>
    <ol>{days.map(d => <li key={d.key} tabIndex={d.calls ? 0 : undefined}><i style={{ height: top ? d.usd / top * 100 + "%" : 0 }} />
      <span className="adm-tip">{d.n} {name}: {measuredUsd(d)}, {number(d.calls)} გამოძახება</span><b aria-hidden="true">{d.n === 1 || d.n % 5 === 0 ? d.n : ""}</b></li>)}</ol></figure>
}
// Small prompt runs can cost less than a cent. Preserve both the sign
// and enough precision to see whether reading repaid the write premium.
function cacheUsd(value: number) {
  const n = Math.abs(value)
  return (value < 0 ? "−" : "") + (n > 0 && n < 0.000001 ? "<$0.000001" : "$" + n.toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 6,
  }))
}

function PromptCache({ data }: { data: MonthCosts["promptCache"] }) {
  if (!data.calls) return null
  const known = data.pricedCalls > 0
  return <section className="adm-block" id="prompt-cache">
    <h2>ტექსტის ქეშირება</h2>
    <dl className="adm-figures">
      <div><dt>{data.netUsd < 0 ? "დამატებითი ხარჯი" : "სავარაუდო დანაზოგი"}</dt>
        <dd>{known ? cacheUsd(Math.abs(data.netUsd)) : "უცნობია"}</dd>
        <small>თანხა დათვლილია {number(data.calls)} მოთხოვნიდან {number(data.pricedCalls)}-ზე</small></div>
      <div><dt>ქეშიდან წაკითხული წილი</dt><dd>{percent(data.cached, data.input)}</dd>
        <small>{data.input ? number(data.input) + " ტოკენიდან " + number(data.cached) : "რაოდენობა უცნობია"}</small></div>
      <div><dt>მიწოდებული ტექსტის ხარჯი</dt><dd>{known ? cacheUsd(data.inputUsd) : "უცნობია"}</dd>
        <small>{known ? "იგივე ტექსტი ქეშის გარეშე · " + cacheUsd(data.baselineUsd) : "შედარებისთვის მონაცემები არ გვაქვს"}</small></div>
      <div><dt>ქეშში ჩაწერის დანამატი</dt><dd>{known ? cacheUsd(data.writePremiumUsd) : "უცნობია"}</dd>
        <small>{data.measuredCalls ? number(data.written) + " ტოკენი" : "რაოდენობა უცნობია"}</small></div>
    </dl>
    {data.measuredCalls < data.calls && <p className="adm-quiet">{number(data.calls - data.measuredCalls)} მოთხოვნაზე ქეშის მონაცემები არასრულია. ეს მოთხოვნები შედარებაში არ შედის.</p>}
    {data.pricedCalls < data.measuredCalls && <p className="adm-quiet">{number(data.measuredCalls - data.pricedCalls)} მოთხოვნაზე ტარიფი უცნობია. მათი ტოკენები მხოლოდ რაოდენობაში შედის.</p>}
    <details className="adm-offer-create"><summary>ეტაპებისა და მოდელების მიხედვით</summary>
      <table className="adm-table">
        <thead><tr><th scope="col">ეტაპი და მოდელი</th>
          {["ტოკენები", "წაკითხული", "ჩაწერილი", "ქეშის გარეშე", "ქეშით", "დანაზოგი"].map(label =>
            <th key={label} scope="col" className="num">{label}</th>)}
        </tr></thead>
        <tbody>{data.byStageModel.map(row => <tr key={row.stage + "/" + row.model}>
          <th scope="row">{stageLabels[row.stage]}<small>{row.model}</small>
            {row.pricedCalls < row.calls && <small>თანხა დათვლილია {row.calls} მოთხოვნიდან {row.pricedCalls}-ზე</small>}</th>
          <td className="num" data-label="ტოკენები">{row.measuredCalls ? number(row.input) : "—"}</td>
          <td className="num" data-label="წაკითხული">{row.measuredCalls ? number(row.cached) : "—"}</td>
          <td className="num" data-label="ჩაწერილი">{row.measuredCalls ? number(row.written) : "—"}</td>
          <td className="num" data-label="ქეშის გარეშე">{row.pricedCalls ? cacheUsd(row.baselineUsd) : "—"}</td>
          <td className="num" data-label="ქეშით">{row.pricedCalls ? cacheUsd(row.inputUsd) : "—"}</td>
          <td className="num" data-label="დანაზოგი" data-bad={row.netUsd < 0 || undefined}>{row.pricedCalls ? cacheUsd(row.netUsd) : "—"}</td>
        </tr>)}</tbody>
      </table>
    </details>
    <p className="adm-foot">ვითვლით მოდელისთვის მიწოდებული ტექსტის ხარჯს. ქეშიდან წაკითხვით მიღებულ შეღავათს ვაკლებთ ჩაწერის დანამატს. უარყოფითი სხვაობა დამატებით ხარჯს ნიშნავს. პასუხის, ძიებისა და მედიის ღირებულება ამ შედარებაში არ შედის.</p>
  </section>
}

export function CostsView({ costs: c, month, current, rate, images, pilot = false }: {
  costs: MonthCosts; month: Month; current: string; rate: Rate; images?: ImageSummary; pilot?: boolean
}) {
  const s = c.summary, people = s.byOwner.filter(o => o.usd > 0 || o.key !== NO_OWNER)
  const missingCalls = s.unmeteredCalls + s.unpriced.reduce((n, m) => n + m.calls, 0)
  const averageStudy = c.studies.finished ? c.studies.usd / c.studies.finished : null
  return <>
    <Head title="ხარჯი"><nav className="adm-month" aria-label="თვე">
      <Link href={"/admin/costs?month=" + month.previous} aria-label="წინა თვე">←</Link><strong>{monthName(month.key)}</strong>
      {month.key < current ? <Link href={"/admin/costs?month=" + month.next} aria-label="შემდეგი თვე">→</Link> : <span aria-hidden="true">→</span>}</nav></Head>
    <dl className="adm-figures">
      <div><dt>სულ მოდელებში</dt><dd>{measuredUsd({ ...s, missingCalls })}</dd><small>{rate && !missingCalls ? `დაახლოებით ${gel(Math.round(s.usd * rate.rate))} · ` : ""}წინა თვეში {usd(c.previousUsd)}</small></div>
      <div><dt>ერთი უფასო კვლევა</dt><dd>{averageStudy === null ? "—" : usd(averageStudy)}</dd><small>{c.studies.finished ? `დასრულდა ${c.studies.finished}, საშუალო ფასი` : "ამ თვეში არ დასრულებულა"}</small></div>
      <div><dt>ერთი გადამხდელის მოყვანა</dt><dd>{c.converted ? usd(s.freeStudyUsd / c.converted) : "—"}</dd><small>{c.converted ? `კვლევების ხარჯი გაყოფილი ${c.converted} ახალ გადამხდელზე` : `კვლევებში ${usd(s.freeStudyUsd)}, ახალი გადამხდელი არ არის`}</small></div>
      <div><dt>უარყოფილ პასუხებზე</dt><dd>{usd(s.rejectedUsd)}</dd><small>{percent(s.rejectedUsd, s.usd)} · {number(s.rejectedCalls)} პასუხმა შემოწმება ვერ გაიარა</small></div>
    </dl>
    <Gaps costs={s} />
    <PromptCache data={c.promptCache} />
    {images && <ImageCosts images={images} pilot={pilot} people={c.people} month={month.key} />}
    {s.calls ? <>
      <DayChart month={month} costs={s} />
      <div className="adm-columns">
        <section><h2>რაში</h2><Bars rows={s.byStage.map(x => ({ ...x, name: stageLabels[x.key as Stage] }))} /></section>
        <section><h2>რომელ მოდელში</h2><Bars rows={s.byModel.map(x => ({ ...x, name: x.key }))} /></section>
      </div>
      <section className="adm-block"><h2>ვისზე</h2><table className="adm-table">
        <thead><tr><th scope="col">ადამიანი</th><th scope="col">ტარიფი</th><th scope="col" className="num">გამოძახება</th><th scope="col" className="num">ხარჯი</th><th scope="col" className="num">ფასის წილი</th></tr></thead>
        <tbody>{people.map(o => { const p = c.people.get(o.key), monthly = p?.plan && p.period ? monthlyGel(p.plan, p.period) : null
          return <tr key={o.key || "deleted"}><th scope="row">{p ? <Link href={personLink(o.key)}>{p.name}</Link> : "წაშლილი ანგარიშები"}{p && <small>{p.email}</small>}</th>
            <td data-label="ტარიფი">{p?.plan ? `${planName(p.plan)}, ${p.period ? periodName(p.period) + " · სატესტო" : "პერსონალური შეთავაზება"}` : p ? "უფასო" : "—"}</td><td data-label="გამოძახება" className="num">{number(o.calls)}</td>
            <td data-label="ხარჯი" className="num">{o.missingCalls ? measuredUsd(o) : <Cost value={o.usd} />}</td>
            <td data-label="ფასის წილი" className="num" data-none={!monthly || !rate || undefined}>{monthly && rate && !o.missingCalls ? percent(o.usd * rate.rate, monthly) : "—"}</td></tr> })}</tbody>
      </table></section>
    </> : <p className="adm-quiet">ამ თვეში მოდელები არ გამოუყენებიათ.</p>}
    <p className="adm-foot">თანხას პროვაიდერების მიერ დაბრუნებული ტოკენების რაოდენობითა და შესაბამისი ტარიფებით ვაფასებთ. ზუსტი თანხა შეამოწმეთ OpenAI-ისა და Google-ის ანგარიშებში. დღეები თბილისის დროითაა.
      {rate ? ` ეროვნული ბანკის კურსი ${rate.date}: $1\u00a0=\u00a0${rate.rate}\u00a0₾.` : " ეროვნული ბანკის კურსი ახლა მიუწვდომელია, ამიტომ ლარის რიცხვები დამალულია."}</p>
  </>
}

// ---- Log -----------------------------------------------------------------------------

export function LogView({ entries }: { entries: LogEntry[] }) {
  const days = Map.groupBy(entries, e => day(e.at))
  return <><Head title="ჟურნალი"><p>ბოლო {entries.length} მოვლენა</p></Head>
    {[...days].map(([name, list]) => <section key={name} className="adm-block"><h2 className="adm-label">{name}</h2>
      <ul className="adm-log">{list.map(e => <li key={e.id}><time dateTime={e.at}>{new Date(e.at).toLocaleTimeString("ka-GE", { timeZone: zone, hour: "2-digit", minute: "2-digit" })}</time>
        <span>{e.text}</span>{e.ownerId ? <Link href={personLink(e.ownerId)}>{e.person}</Link> : <span>{e.person}</span>}</li>)}</ul></section>)}</>
}
