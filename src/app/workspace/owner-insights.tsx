"use client"

import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import { useRef, useState, type FormEvent } from "react"
import { currentWeek, weekLabel } from "../../application/dashboard/model"
import { intakeLocations, type FollowerLocations, type LocationRow } from "../../blueprints/social/strategy/language"
import { validateCaseReview, type InquiryCase } from "../../blueprints/social/strategy/small-account"

type Review = { week: string; reviewedAt: string | null; inquiries: InquiryCase[]; followerLocations: FollowerLocations[] }
const endpoint = "/api/social-strategy/insights"
function cabinetRequest(brand: string, week: string, payload?: object) {
  const body = new FormData()
  body.set("action", payload ? "insights.save" : "insights.read")
  body.set("id", brand)
  body.set("week", week)
  if (payload) body.set("payload", JSON.stringify(payload))
  return fetch("/cabinet/brand", { method: "POST", body, cache: "no-store" })
}
const channels = SOCIAL_CHANNEL_NAMES
const topics = { price: "ფასი", size: "ზომა", viewing: "დათვალიერება", availability: "ხელმისაწვდომობა", shipping: "მიწოდება", order: "შეკვეთა", other: "სხვა" }
const sources = { unknown: "უცნობია", directMessage: "პირადი შეტყობინება", comment: "კომენტარი", collaboration: "თანამშრომლობა", event: "ღონისძიება", privateLink: "პირადად გაზიარებული ბმული" }
const steps = { pending: "ელოდება პასუხს", answered: "ვუპასუხეთ", assetShared: "მასალა გავუზიარეთ", meeting: "შეხვედრა", purchased: "შეძენა", closed: "დასრულდა" }

function choices(options: Record<string, string>) {
  return Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label}</option>)
}
function weekChoices() {
  const monday = new Date(currentWeek() + "T12:00:00Z")
  return Array.from({ length: 8 }, (_, i) => new Date(monday.getTime() - i * 604800000).toISOString().slice(0, 10))
}
function lines(rows: LocationRow[] = []) {
  return rows.map(r => r.name + " " + r.value).join("\n")
}
function locations(text: string) {
  return text.split("\n").map(s => s.trim()).filter(Boolean).map(s => {
    const pair = /^(.+?)\s+(\d+(?:[.,]\d+)?)$/u.exec(s)
    if (!pair) throw Error("თითო ხაზზე ჩაწერეთ ადგილის სახელი, გამოტოვეთ ადგილი და მიუწერეთ რიცხვი.")
    return { name: pair[1]!, value: Number(pair[2]!.replace(",", ".")) }
  })
}
const newCode = () => crypto.randomUUID().replaceAll("-", "")

function InsightForm({ review, brandId, saving, setSaving, reload, cabinet }: {
  cabinet: boolean
  review: Review; brandId: string; saving: boolean; setSaving: (busy: boolean) => void
  reload: (contact: string | undefined) => Promise<void>
}) {
  const [mode, setMode] = useState("locations")
  const [selected, select] = useState("")
  const [error, setError] = useState("")
  const draft = useRef<string | null>(null)
  const dirty = useRef(false)
  const geo = mode === "locations"
  const sample = geo ? review.followerLocations.find(row => row.source + ":" + row.profileUrl === selected) : undefined
  const entry = !geo ? review.inquiries.find(row => row.caseRef === selected) : undefined
  const contacts = new Set(review.inquiries.map(row => row.contactRef))
  function change(next: string, key: string) {
    if (dirty.current && !window.confirm("გადავიდეთ სხვა ჩანაწერზე? შეუნახავი ცვლილებები დაიკარგება.")) return
    draft.current = null
    dirty.current = false
    setError(""); setMode(next); select(key)
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (saving) return
    const data = new FormData(e.currentTarget)
    const field = (name: string) => String(data.get(name) ?? "").trim()
    setError(""); setSaving(true)
    try {
      const channel = field("channel") as InquiryCase["channel"]
      const payload: { followerLocations?: FollowerLocations[]; inquiries?: InquiryCase[] } = {}
      if (geo) {
        if (!data.has("confirmed")) throw Error("დაადასტურეთ სტატისტიკის წყარო.")
        const [row] = intakeLocations([{ channel, source: "client_screenshot", confirmed: true,
          profileUrl: field("url"), asOf: field("asOf"), unit: field("unit") as FollowerLocations["unit"],
          countries: locations(field("countries")), cities: locations(field("cities")) }], new Date().toISOString().slice(0, 10))
        if (!row || (!sample && review.followerLocations.some(l => l.profileUrl === row.profileUrl && l.source === row.source)))
          throw Error("ეს ანგარიში უკვე დამატებულია. შესაცვლელად აირჩიეთ შენახული ჩანაწერი.")
        payload.followerLocations = [row]
      } else {
        draft.current ??= newCode()
        const item: InquiryCase = {
          caseRef: entry?.caseRef ?? "case-" + draft.current,
          contactRef: entry?.contactRef ?? (field("contact") || "contact-" + newCode()), channel,
          product: field("product"), question: field("question") as InquiryCase["question"],
          privateSummary: field("summary"), source: field("source") as InquiryCase["source"],
          followUp: field("step") as InquiryCase["followUp"],
        }
        validateCaseReview({ week: review.week, availability: "available", reviewedAt: "", observations: [], unknowns: [], execution: [], businessContext: "", inquiries: [item] })
        payload.inquiries = [item]
      }
      const update = { expectedReviewedAt: review.reviewedAt, ...payload }
      const response = await (cabinet ? cabinetRequest(brandId, review.week, update)
        : fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ brandId, week: review.week, ...update }) }))
      const result = await response.json()
      if (!response.ok || !result.saved) throw Error(result.message || "ვერ შევინახეთ. თავიდან გახსენით კვირა.")
      dirty.current = false
      await reload(payload.inquiries?.[0]?.contactRef)
    } catch (ex) {
      setError(ex instanceof Error && /[ა-ჰ]/u.test(ex.message) ? ex.message : "შენახვა ვერ დადასტურდა. გადაამოწმეთ კვირა ხელახლა.")
    } finally { setSaving(false) }
  }
  return <div className="strategy-form">
    <div className="strategy-grid">
      <label>მონაცემი<select disabled={saving} value={mode} onChange={e => change(e.target.value, "")}>
        <option value="locations">მიმდევრების მდებარეობა</option><option value="case">მომართვები</option>
      </select></label>
      <label>ჩანაწერი<select disabled={saving} value={selected} onChange={e => change(mode, e.target.value)}>
        <option value="">ახალი ჩანაწერი</option>
        {geo ? review.followerLocations.map(l => <option key={l.source + l.profileUrl} value={l.source + ":" + l.profileUrl}>{l.profileUrl} · {l.asOf} · {l.source === "authorized_api" ? "API" : "ხელით"}</option>)
          : review.inquiries.map(i => <option key={i.caseRef} value={i.caseRef}>{i.product} · {topics[i.question]} · {i.caseRef.slice(-8)}</option>)}
      </select></label>
    </div>
    <form key={mode + selected} autoComplete="off" onSubmit={save} onChange={() => { dirty.current = true }}>
      <fieldset disabled={saving || sample?.source === "authorized_api"} className="strategy-form" style={{ border: 0, minWidth: 0, padding: 0, margin: 0 }}>
        <label>არხი<select name="channel" defaultValue={sample?.channel ?? entry?.channel ?? "instagram"}>
          {sample || entry ? choices({ [(sample ?? entry)!.channel]: channels[(sample ?? entry)!.channel] }) : choices(channels)}
        </select></label>
        {geo ? <>
          <p className="ws-muted">Insights-ში გახსენით მიმდევრების ძირითადი მდებარეობები. გადმოწერეთ მხოლოდ ცხრილის მონაცემები. სურათის ატვირთვა საჭირო არ არის.</p>
          <label>ბრენდის პროფილის ბმული<input required type="url" name="url" readOnly={!!sample} defaultValue={sample?.profileUrl} maxLength={400} /></label>
          <div className="strategy-grid">
            <label>სტატისტიკის თარიღი<input required name="asOf" type="date" defaultValue={sample?.asOf} /></label>
            <label>საზომი<select name="unit" defaultValue={sample?.unit ?? "percent"}><option value="percent">პროცენტი</option><option value="count">რაოდენობა</option></select></label>
          </div>
          <small>შეავსეთ ერთი ან ორივე სია. ყოველ ხაზზე ჩაწერეთ ერთი ადგილი და რიცხვი, მაგალითად „თბილისი 18,5“. ქალაქებისა და ქვეყნების მაჩვენებლები არ ჯამდება.</small>
          <div className="strategy-grid">
            <label>ქვეყნები<textarea name="countries" rows={3} defaultValue={lines(sample?.countries)} /></label>
            <label>ქალაქები<textarea name="cities" rows={3} defaultValue={lines(sample?.cities)} /></label>
          </div>
          {sample?.source === "authorized_api" ? <small>ავტომატურად მიღებული მონაცემები მხოლოდ სანახავადაა.</small> :
            <label><input required type="checkbox" name="confirmed" style={{ width: "auto" }} /> ვადასტურებ, რომ მონაცემები ამ ანგარიშის სტატისტიკიდანაა და მათი გამოყენების უფლება მაქვს.</label>}
        </> : <>
          <p className="ws-muted">არ ჩაწეროთ სახელი, მომხმარებლის სახელი, ტელეფონი ან პირადი მიმოწერა. კონტაქტს კოდი ენიჭება. მის ვინაობას თქვენი ჩანაწერებით დააკავშირებთ.</p>
          {entry ? <small>კონტაქტის კოდი · {entry.contactRef}</small> : <label>კონტაქტი<select name="contact">
            <option value="">ახალი კოდი</option>{[...contacts].map(id => <option key={id} value={id}>{id}</option>)}</select></label>}
          <label>პროდუქტი ან ნამუშევარი<input name="product" required maxLength={160} defaultValue={entry?.product} /></label>
          <label>თემა<select name="question" defaultValue={entry?.question ?? "other"}>{choices(topics)}</select></label>
          <label>რა იკითხა<input name="summary" required maxLength={360} defaultValue={entry?.privateSummary} /></label>
          <div className="strategy-grid">
            <label>საიდან მოვიდა<select name="source" defaultValue={entry?.source}>{choices(sources)}</select></label>
            <label>შედეგი<select name="step" defaultValue={entry?.followUp}>{choices(steps)}</select></label>
          </div>
        </>}
        {sample?.source !== "authorized_api" && <button type="submit" className="ws-button ws-button-green">{saving ? "ინახება…" : selected ? "ჩანაწერის განახლება" : "ჩანაწერის დამატება"}</button>}
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
  </div>
}

// Load only on explicit request. The brand key on the parent prevents
// private state carrying over when an owner switches brands.
export function OwnerInsights({ brandId, cabinet = false, onSave }: { brandId: string; cabinet?: boolean; onSave?: () => void }) {
  const [review, setReview] = useState<Review | null>(null)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState("")
  const [week, setWeek] = useState("")
  const [weeks, setWeeks] = useState<string[]>([])
  async function load(date: string, saved = false, contact?: string) {
    if (loading || !date || (saving && !saved)) return
    if (!saved && review && !window.confirm("თავიდან ჩავტვირთოთ კვირა? შეუნახავი ცვლილებები დაიკარგება.")) return
    setLoading(true); setReview(null); setStatus(""); setWeek(date)
    try {
      const query = new URLSearchParams({ brand: brandId, week: date })
      const response = await (cabinet ? cabinetRequest(brandId, date) : fetch(endpoint + "?" + query.toString(), { cache: "no-store" }))
      const data = await response.json()
      if (!response.ok || data.week !== date || !Array.isArray(data.inquiries) || !Array.isArray(data.followerLocations)) throw Error()
      setReview(data)
      if (saved) onSave?.()
      if (saved) setStatus(contact ? "შენახულია. კონტაქტის კოდი · " + contact : "შენახულია. მონაცემებს შემდეგი შეფასებისას გავითვალისწინებთ.")
    } catch {
      setStatus((saved ? "ჩანაწერი შენახულია. " : "") + "კვირა ვერ ჩაიტვირთა. სცადეთ ხელახლა.")
    } finally { setLoading(false) }
  }
  return <details className="ws-card" onToggle={e => {
    if (e.currentTarget.open && !week) {
      const options = weekChoices()
      setWeeks(options)
      void load(options[0]!)
    }
  }}>
    <summary>აუდიტორია და მომართვები</summary>
    <p className="ws-muted">აქ შეგიძლიათ დაამატოთ მიმდევრების მდებარეობა და ცალკეული კითხვები. შენახვა რეკლამას არ გაუშვებს.</p>
    {week && <div className="strategy-form">
      <label>კვირა<select disabled={loading || saving} value={week} onChange={e => void load(e.target.value)}>
        {weeks.map(day => <option key={day} value={day}>{weekLabel(day)}</option>)}
      </select></label>
      <button type="button" disabled={loading || saving} className="ws-button ws-button-outline" onClick={() => void load(week)}>კვირის განახლება</button>
    </div>}
    <p role="status">{loading ? "იტვირთება…" : status}</p>
    {review && <InsightForm cabinet={cabinet} key={week} review={review} brandId={brandId} saving={saving} setSaving={setSaving} reload={contact => load(week, true, contact)} />}
  </details>
}
