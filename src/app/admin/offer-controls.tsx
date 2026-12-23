"use client"

import { useRef, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"
import { offerPrice, parseOfferForm, toTetri } from "./offer-input"

export function CopyOffer({ link }: { link: string }) {
  const field = useRef<HTMLInputElement>(null)
  const [hint, setHint] = useState("")
  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setHint("ბმული დაკოპირდა.")
    } catch {
      field.current?.focus()
      field.current?.select()
      setHint("ბმული მონიშნულია. დააკოპირე ხელით.")
    }
  }
  return <div className="adm-offer-copy" data-clarity-mask="true">
    <input aria-label="პირადი ბმული" dir="ltr" ref={field} readOnly value={link} onFocus={e => e.currentTarget.select()} />
    <button className="adm-button adm-plain" type="button" onClick={copy}>ბმულის კოპირება</button>
    <small role="status">{hint}</small>
  </div>
}

export function OfferCreator({ email, initiallyOpen }: { email: string; initiallyOpen: boolean }) {
  const [expanded, setExpanded] = useState(initiallyOpen)
  return <details id="create" className="adm-offer-create" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>ახალი შეთავაზება</summary>
    <p className="adm-quiet">ფასი მთელ პერიოდს მოიცავს. სერვისი ავტომატურად არ განახლდება.</p>
    <CreateForm email={email} />
  </details>
}

function CreateForm({ email }: { email: string }) {
  const router = useRouter()
  const [price, setPrice] = useState("")
  const [unit, setUnit] = useState("months")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState("")
  const amount = toTetri(price)
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new URLSearchParams()
    new FormData(event.currentTarget).forEach((v, k) => data.append(k, String(v)))
    if (!parseOfferForm(data)) {
      setError("გადაამოწმე ფასი, ვადები და ელფოსტა. ფასი ჩაწერე ლარებში, მაქსიმუმ ორი ციფრით მძიმის შემდეგ.")
      return
    }
    setBusy(true)
    setError("")
    try {
      const response = await fetch("/admin/offers/action", { method: "POST", body: data, headers: { accept: "application/json" } })
      if (response.status === 401 || response.status === 403) {
        setError("სესიას ვადა გაუვიდა. გვერდი განაახლე და ხელახლა შედი ანგარიშში.")
        return
      }
      const result = await response.json()
      if (!response.ok || typeof result.link !== "string") throw Error()
      setLink(result.link)
      router.refresh()
    } catch {
      setError("შექმნა ვერ დავადასტურეთ. სანამ ხელახლა სცდი, განაახლე გვერდი და შეამოწმე შეთავაზებების სია.")
    } finally {
      setBusy(false)
    }
  }

  if (link) return <div className="adm-block">
    <p role="status">შეთავაზება მზადაა. დააკოპირე ბმული და პირადად გაუგზავნე ადრესატს.</p>
    <CopyOffer link={link} />
    <button type="button" className="adm-button adm-plain" onClick={() => { setLink(""); setPrice(""); setUnit("months") }}>კიდევ ერთი შეთავაზება</button>
  </div>

  return <form method="post" action="/admin/offers/action" onSubmit={create} autoComplete="off" data-clarity-mask="true">
    <input type="hidden" name="action" value="create" />
    <fieldset className="adm-offer-fields" disabled={busy}>
      <label>პაკეტი
        <select name="plan" required>{Object.entries(SUBSCRIPTION_PLANS).map(([id, p]) =>
          <option key={id} value={id}>{p.name} · {p.brandLimit === 1 ? "1 ბრენდი" : p.brandLimit + " ბრენდამდე"}</option>)}</select>
      </label>
      <label>სრული ფასი ლარებში
        <input name="price" required inputMode="decimal" maxLength={9} placeholder="მაგ. 150" value={price}
          onChange={e => setPrice(e.target.value)} aria-invalid={price && amount === null ? true : undefined}/>
        <small>{price && amount === null ? "მიუთითე 0–100 000 ₾, თეთრების ჩათვლით." :
          amount === null ? "უფასო წვდომისთვის ჩაწერე 0." :
          amount === 0 ? "დადასტურების შემდეგ წვდომა უფასოდ ჩაირთვება." : "ერთჯერადი გადახდა · " + offerPrice(amount)}</small>
      </label>
      <div>
        <label htmlFor="offer-duration">მომსახურების ვადა</label>
        <div className="adm-offer-term">
          <input id="offer-duration" name="duration" type="number" min={1} max={unit === "days" ? 365 : 12} defaultValue={1} required />
          <select name="unit" aria-label="ვადის ერთეული" value={unit} onChange={e => setUnit(e.target.value)}>
            <option value="months">თვე</option><option value="days">დღე</option>
          </select>
        </div>
        <small>{unit === "days" ? "1–365 დღე" : "1–12 თვე"}</small>
      </div>
      <label>შეთავაზების ვადა დღეებში
        <input name="expiryDays" type="number" min={1} max={90} defaultValue={7} required/>
        <small>მიღებისა და გადახდისთვის · 1–90 დღე</small>
      </label>
      <label>მიმღების ელფოსტა <span className="adm-quiet">სურვილისამებრ</span>
        <input type="email" name="email" defaultValue={email} maxLength={254} dir="ltr" placeholder="name@example.com"/>
        <small>თუ მიუთითებ, შეთავაზებას მხოლოდ ამ ელფოსტის მფლობელი მიიღებს.</small>
      </label>
      <label>შენიშვნა ადმინისთვის <span className="adm-quiet">სურვილისამებრ</span>
        <textarea name="note" maxLength={500} rows={2} placeholder="ვისთვისაა და რაზე შეთანხმდით" />
        <small>მიმღები ამ ჩანაწერს ვერ ნახავს.</small>
      </label>
    </fieldset>
    {error && <p className="cab-alert" role="alert">{error}</p>}
    <button className="adm-button" type="submit" disabled={busy}>{busy ? "იქმნება…" : "პირადი ბმულის შექმნა"}</button>
  </form>
}
