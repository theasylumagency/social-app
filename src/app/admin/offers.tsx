import Link from "next/link"
import { planName } from "../../application/admin-console/model"
import { authOrigin } from "../../lib/auth/environment"
import { liveGateway } from "../../lib/billing/payments"
import type { AdminOffer } from "../../lib/billing/offers"
import { CopyOffer, OfferCreator } from "./offer-controls"
import { offerPrice } from "./offer-input"

type Status = AdminOffer["status"]
const statusLabels: Record<Status, string> = {
  open: "ბმული მზადაა", claimed: "დასადასტურებელია", approved: "გადახდას ელოდება", processing: "გადახდა მოწმდება",
  active: "მოქმედია", rejected: "უარყოფილია", revoked: "გაუქმებულია", expired: "შეთავაზების ვადა ამოიწურა",
  refund_pending: "დაბრუნება მოწმდება", refunded: "თანხა დაბრუნდა", review: "გადასამოწმებელია", ended: "მომსახურება დასრულდა",
}
const filters: { key: string; label: string; statuses: Status[] }[] = [
  { key: "", label: "ყველა", statuses: [] },
  { key: "claimed", label: "დასადასტურებელი", statuses: ["claimed"] },
  { key: "open", label: "ღია", statuses: ["open", "approved"] },
  { key: "check", label: "გადასამოწმებელი", statuses: ["processing", "refund_pending", "review"] },
  { key: "active", label: "მოქმედი", statuses: ["active"] },
  { key: "closed", label: "დახურული", statuses: ["expired", "ended", "revoked", "rejected", "refunded"] },
]
const stamp = (value: Date) => value.toLocaleString("ka-GE", {
  timeZone: "Asia/Tbilisi", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
})

function Action({ id, action, label, confirm }: { id: string; action: "approve" | "reject" | "revoke" | "refund" | "retryRefund" | "refresh"; label: string; confirm?: string }) {
  return <form action="/admin/offers/action" method="post">
    <input type="hidden" name="id" value={id}/>
    {confirm && <label className="adm-offer-check"><input name="confirm" type="checkbox" value={id} required/>{confirm}</label>}
    <button className={action === "approve" || action === "refresh" ? "adm-button" : "adm-button adm-plain"}
      name="action" value={action}>{label}</button>
  </form>
}

function Decisions({ offer: o }: { offer: AdminOffer }) {
  const { id, status } = o
  if (status === "processing" || status === "refund_pending" || status === "review") {
    return <div className="adm-actions">
      <Action id={id} action="refresh" label="ბანკში სტატუსის შემოწმება" />
      {status === "refund_pending" && o.canRetryRefund && o.amount > 0 && <details className="adm-confirm">
        <summary>დაბრუნების ხელახლა მოთხოვნა</summary><div>
          <p>გადაამოწმე წინა მოთხოვნა ბანკში. ხელახლა გაგზავნე მხოლოდ მაშინ, თუ დაბრუნება ბანკში არ დაფიქსირებულა.</p>
          <Action id={id} action="retryRefund" confirm={"ვადასტურებ " + offerPrice(o.amount) + "-ის ხელახლა მოთხოვნას"} label="მოთხოვნის ხელახლა გაგზავნა" />
        </div></details>}
    </div>
  }
  if ((status === "active" || status === "ended") && o.amount > 0) {
    return <details className="adm-confirm"><summary>თანხის დაბრუნება</summary><div>
      <p>ბანკს გაეგზავნება სრული თანხის დაბრუნების მოთხოვნა. დაბრუნების დადასტურების შემდეგ ამ შეთავაზებით მიღებული წვდომა შეწყდება.</p>
      <Action id={id} action="refund" confirm={"ვადასტურებ " + offerPrice(o.amount) + "-ის დაბრუნებას"} label="დაბრუნების მოთხოვნის გაგზავნა" />
    </div></details>
  }
  if (status !== "claimed" && status !== "open" && status !== "approved") return null
  return <div className="adm-actions">
    {status === "claimed" && <>
      <Action id={id} action="approve" confirm="გადავამოწმე, რომ ანგარიში ეკუთვნის ადრესატს"
        label={o.amount === 0 ? "უფასო წვდომის ჩართვა" : "გადახდის დაშვება"}/>
      <details className="adm-confirm"><summary>უარყოფა</summary><div>
        <p>ამ ანგარიშს შეთავაზებით სარგებლობის უფლებას არ მისცემ.</p>
        <Action id={id} action="reject" label="მოთხოვნის უარყოფა" />
      </div></details>
    </>}
    <details className="adm-confirm"><summary>გაუქმება</summary><div>
      <p>ამ ბმულით შეთავაზებას ვეღარავინ მიიღებს.</p>
      <Action id={id} action="revoke" label="შეთავაზების გაუქმება" />
    </div></details>
  </div>
}

function OfferRow({ offer: o }: { offer: AdminOffer }) {
  const invitation = ["open", "claimed", "approved"].includes(o.status)
  return <li id={"offer-" + o.id} data-state={o.status}>
    <div className="adm-meta"><span>{statusLabels[o.status]}</span><time dateTime={o.createdAt.toISOString()}>შეიქმნა {stamp(o.createdAt)}</time></div>
    <h3>{o.customerName || o.customerEmail || o.email || "პირადი ბმული"}{o.customerName && o.customerEmail && <> · <bdi>{o.customerEmail}</bdi></>}</h3>
    {o.email && o.customerEmail && <p>მოწვეულია <bdi>{o.email}</bdi></p>}
    <p><strong>{planName(o.plan)} · {o.duration} {o.unit === "days" ? "დღე" : "თვე"} · {offerPrice(o.amount)}</strong></p>
    {o.note && <blockquote><small>შიდა ჩანაწერი</small>{o.note}</blockquote>}
    {invitation && <small>შეთავაზების ბოლო ვადა · {stamp(o.expiresAt)}</small>}
    {o.startsAt && o.endsAt && <small>მომსახურების პერიოდი · {stamp(o.startsAt)} — {stamp(o.endsAt)}</small>}
    {o.status === "open" && <CopyOffer link={new URL("/offer/" + encodeURIComponent(o.code), authOrigin()).href}/>}
    {o.status === "claimed" && <small>დადასტურების შემდეგ UNDA მიმღებს ელფოსტით შეატყობინებს.</small>}
    <Decisions offer={o}/>
  </li>
}

export function OffersView({ offers, email, show, issue, saved }: { offers: AdminOffer[]; email: string; show: string; issue: string; saved: string }) {
  const current = filters.find(f => f.key === show) ?? filters[0]!
  const matching = (statuses: Status[]) => statuses.length ? offers.filter(o => statuses.includes(o.status)) : offers
  const visible = matching(current.statuses)
  return <>
    <header className="adm-head"><h1>პერსონალური შეთავაზებები</h1>
      <p>შექმენი ბმული ერთი ადამიანისთვის. როცა ის შეთავაზების მიღებას მოითხოვს, აქ გადაამოწმებ მის ვინაობას.</p>
    </header>
    {!liveGateway() && <p className="adm-test">საქართველოს ბანკით გადახდა ჯერ გამორთულია. ბმულის შექმნა და უფასო წვდომის მინიჭება უკვე შეგიძლია.</p>}
    {issue && <p className="cab-alert" role="alert">{issue === "form" ? "შეამოწმე შევსებული ველები და დადასტურების მონიშვნა." :
      "ცვლილება ვერ დავადასტურეთ. გადაამოწმე მიმდინარე მდგომარეობა, სანამ ხელახლა სცდი."}</p>}
    {saved && <p className="cab-notice" role="status">{saved === "create" ? "ბმული მზადაა. დააკოპირე და პირადად გაუგზავნე ადრესატს." :
      saved === "refund" || saved === "retryRefund" ? "დაბრუნების მოთხოვნა მიღებულია. საბოლოო შედეგი ბანკის პასუხის შემდეგ გამოჩნდება." : "მდგომარეობა განახლდა."}</p>}
    <OfferCreator key={email} email={email} initiallyOpen={!!email || !offers.length || issue === "form"} />
    <section className="adm-block" data-clarity-mask="true">
      <h2>შეთავაზებების სია</h2>
      <nav className="adm-chips" aria-label="შეთავაზების მდგომარეობა">{filters.map(f => <Link key={f.key}
        href={f.key ? "/admin/offers?show=" + f.key : "/admin/offers"} aria-current={current === f ? "page" : undefined}>
        {f.label}<span>{matching(f.statuses).length}</span></Link>)}</nav>
      {visible.length ? <ul className="adm-items adm-offer-list">{visible.map(o => <OfferRow key={o.id} offer={o}/>)}</ul>
        : <p className="adm-quiet">{offers.length ? "ასეთი შეთავაზება არ არის." : "პირველი შეთავაზება აქ გამოჩნდება."}</p>}
      {offers.length >= 200 && <p className="adm-foot">სიაში ჩანს ყველა მიმდინარე შეთავაზება და ბოლო 200 ჩანაწერი.</p>}
    </section>
  </>
}
