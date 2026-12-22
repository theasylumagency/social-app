"use client"

import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import { useEffect, useState } from "react"
import type { PostChannel } from "../../blueprints/social/weekly-planning/posts"
import { displayDate } from "../../application/dashboard/model"

type Account = { id: string; channel: PostChannel; name: string; connected: boolean; canPublish: boolean }
type Saved = { calendarWarning?: string; postKey: string; schedule: { id: string; channel: PostChannel; publishAt: string }; publishingAccountId: string;
  lifecycle: { status: "scheduled" | "cancelled"; publishAt?: string } }
const modeOptions = [["social.brandStory", "ბრენდის ამბავი"], ["social.educational", "საგანმანათლებლო"],
  ["social.serviceExplainer", "მომსახურების ახსნა"], ["social.trustBuilder", "ნდობის გაძლიერება"],
  ["social.proofLed", "მტკიცებულებაზე დაფუძნებული"], ["social.directOffer", "პირდაპირი შეთავაზება"]] as const

type Occasion = { id: string; title: string; date: string }

// Date previews include no audience information. A choice concerns this publication,
// not a saved personal preference or an inference about the audience.
function CommunityReviewOptions({ brandId, value, selected, onChange }: {
  brandId: string; value: string; selected: string[]; onChange: (ids: string[]) => void
}) {
  const [choices, setChoices] = useState<Occasion[] | null>([])
  useEffect(() => {
    const when = new Date(value)
    if (!Number.isFinite(when.getTime())) return
    const request = new AbortController()
    const params = new URLSearchParams({ brandId, calendarAt: when.toISOString() })
    fetch("/api/social/schedules?" + params.toString(), { cache: "no-store", signal: request.signal })
      .then(async response => {
        if (!response.ok) throw new Error()
        const data = await response.json() as { choices: Occasion[] }
        if (!request.signal.aborted) setChoices(data.choices)
      })
      .catch(() => { if (!request.signal.aborted) setChoices(null) })
    return () => request.abort()
  }, [brandId, value])
  if (!choices) return <small>თემის ხსოვნის თარიღები ვერ ჩაიტვირთა. პოსტის შესაბამისობა თავად გადაამოწმეთ.</small>
  if (!choices.length) return null
  return <div className="fp-community-check">
    <small>მხოლოდ ამ პოსტისთვის მონიშნეთ თარიღი, თუ ის თქვენი აუდიტორიისთვის მნიშვნელოვანია. გამოქვეყნების გადაწყვეტილებას თავად მიიღებთ.</small>
    {choices.map(item => <label key={item.id}>
      <input type="checkbox" checked={selected.includes(item.id)} onChange={event => onChange(event.target.checked
        ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
      {item.title} · {item.date}
    </label>)}
  </div>
}

export function SocialScheduleControls({ brandId, runId, postKey, channels, enabled }: {
  brandId: string; runId: string; postKey: string; channels: readonly PostChannel[]; enabled: boolean
}) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [saved, setSaved] = useState<Saved[]>([])
  const [account, setAccount] = useState<Record<string, string>>({})
  const [time, setTime] = useState<Record<string, string>>({})
  const [mode, setMode] = useState<Record<string, string>>({})
  const [occasions, setOccasions] = useState<Record<string, string[]>>({})
  const [checked, setChecked] = useState(false)
  const [review, setReview] = useState<{ action: string; tokens: string[] } | null>(null)
  const [replacement, setReplacement] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  useEffect(() => {
    if (!enabled) return
    let active = true
    fetch(`/api/social/schedules?brandId=${encodeURIComponent(brandId)}&runId=${encodeURIComponent(runId)}`, { cache: "no-store" })
      .then(async (response) => { if (!response.ok) throw new Error(); return response.json() })
      .then((data: { accounts: Account[]; schedules: Saved[] }) => { if (active) { setAccounts(data.accounts); setSaved(data.schedules.filter((item) => item.postKey === postKey)) } })
      .catch(() => { if (active) setMessage("განრიგის მონაცემები დროებით ვერ ჩაიტვირთა.") })
    return () => { active = false }
  }, [brandId, enabled, postKey, runId])
  if (!enabled) return null
  function resetReview() { setChecked(false); setReview(null); setMessage("") }
  function selectOccasions(key: string, ids: string[]) {
    resetReview()
    setOccasions(current => ({ ...current, [key]: ids }))
  }
  function changeTime(key: string, before: string | undefined, next: string) {
    // Editing the hour invalidates approval, but the same local day keeps its selected occasions.
    if (before && next && displayDate(before, { year: "numeric" }) === displayDate(next, { year: "numeric" })) resetReview()
    else selectOccasions(key, [])
  }
  function options(key: string, value?: string) {
    return value && <CommunityReviewOptions key={key + value} value={value} brandId={brandId} selected={occasions[key] ?? []}
      onChange={ids => selectOccasions(key, ids)} />
  }
  async function submit(scheduleId?: string) {
    const action = scheduleId ?? "new"
    if (review?.action === action && !checked) return
    const calendarConfirmations = review?.action === action ? review.tokens : []
    resetReview()
    const destinations = channels.flatMap((channel) => account[channel] && time[channel] && mode[channel]
      ? [{ channel, publishingAccountId: account[channel], publishAt: new Date(time[channel]).toISOString(), contentMode: mode[channel],
        communityEventIds: occasions[channel] ?? [] }] : [])
    if (!scheduleId && !destinations.length) { setMessage("აირჩიეთ ანგარიში, ზუსტი დრო და კონტენტის ტიპი."); return }
    if (scheduleId && !replacement[scheduleId]) { setMessage("შეარჩიეთ გამოქვეყნების ახალი დრო."); return }
    setBusy(true)
    try {
      const body = scheduleId
        ? { brandId, scheduleId, publishAt: new Date(replacement[scheduleId]!).toISOString(), calendarConfirmations,
          communityEventIds: occasions[scheduleId] ?? [] }
        : { brandId, runId, postKey, destinations, calendarConfirmations }
      const response = await fetch("/api/social/schedules", { method: scheduleId ? "PATCH" : "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) {
        if (data.calendarReview) setReview({ action, tokens: [...calendarConfirmations, data.calendarReview] })
        throw new Error(data.message)
      }
      if (scheduleId) setSaved(current => current.map(item => item.schedule.id === scheduleId
        ? { ...item, calendarWarning: "", lifecycle: { status: "scheduled", publishAt: data.event.publishAt } } : item))
      else setSaved((current) => [...current, ...data.schedules])
      setMessage("გამოქვეყნების ზუსტი დრო შენახულია.")
    } catch (error) { setMessage(error instanceof Error ? error.message : "განრიგი ვერ შეინახა.") }
    finally { setBusy(false) }
  }
  const extraReview = review && <label><input type="checkbox" checked={checked}
    onChange={event => setChecked(event.target.checked)} disabled={busy} />
    გადავამოწმე ტექსტი, ვიზუალი და აუდიო. პოსტი შეეფერება ამ დღეს და აუდიტორიას.
  </label>
  const active = saved.filter((item) => item.lifecycle.status === "scheduled")
  return <section className="fp-schedule" aria-label="გამოქვეყნების განრიგი">
    <h4>გამოქვეყნების დაგეგმვა</h4>
    {active.map((item) => <div key={item.schedule.id}>
      <p><strong>{SOCIAL_CHANNEL_NAMES[item.schedule.channel]}</strong> · <time dateTime={item.lifecycle.publishAt ?? item.schedule.publishAt}>{displayDate(item.lifecycle.publishAt ?? item.schedule.publishAt, { year: "numeric", hour: "2-digit" })}</time></p>
      {item.calendarWarning && <fieldset disabled={busy}>
        <legend>განრიგი გადასახედია</legend>
        <p>{item.calendarWarning}</p>
        <label>ახალი დრო<input type="datetime-local" value={replacement[item.schedule.id] ?? ""}
          onChange={event => { changeTime(item.schedule.id, replacement[item.schedule.id], event.target.value); setReplacement({ ...replacement, [item.schedule.id]: event.target.value }) }} /></label>
        {options(item.schedule.id, replacement[item.schedule.id])}
        {review?.action === item.schedule.id && extraReview}
        <button type="button" className="wp-button" disabled={review?.action === item.schedule.id && !checked} onClick={() => void submit(item.schedule.id)}>
          დროის შეცვლა
        </button>
      </fieldset>}
    </div>)}
    {channels.map((channel) => { const choices = accounts.filter((item) => item.channel === channel && item.connected && item.canPublish); return <fieldset disabled={busy} onChange={resetReview} key={channel}><legend>{SOCIAL_CHANNEL_NAMES[channel]}</legend>
      <label>ანგარიში<select value={account[channel] ?? ""} onChange={event => { selectOccasions(channel, []); setAccount({ ...account, [channel]: event.target.value }) }}><option value="">აირჩიეთ</option>{choices.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label>ზუსტი დრო<input type="datetime-local" value={time[channel] ?? ""} onChange={event => { changeTime(channel, time[channel], event.target.value); setTime({ ...time, [channel]: event.target.value }) }} /></label>
      <label>კონტენტის ტიპი<select value={mode[channel] ?? ""} onChange={(event) => setMode((value) => ({ ...value, [channel]: event.target.value }))}><option value="">აირჩიეთ</option>{modeOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      {options(channel, time[channel])}
      {!choices.length ? <small>ამ არხზე გამოსაქვეყნებელი ანგარიში ჯერ არ არის დაკავშირებული.</small> : null}
    </fieldset> })}
    {review?.action === "new" && extraReview}
    <button type="button" className="wp-button" disabled={busy || (review?.action === "new" && !checked)} onClick={() => void submit()}>{busy ? "ინახება…" : "განრიგში დამატება"}</button>
    {message ? <p role="status">{message}</p> : null}
  </section>
}
