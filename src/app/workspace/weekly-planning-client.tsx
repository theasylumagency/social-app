"use client"

import { WeeklyVideoStatus } from "../weekly-video-status"
import { canGenerateVideo } from "../../blueprints/social/weekly-planning/production"
import Link from "next/link"
import { WeeklyPreparation, type PreparationResponse } from "./weekly-preparation"
import { WeeklyPostsClient } from "./weekly-posts-client"
import { WeeklyCadenceClient } from "./weekly-cadence-client"
import type { PostCadence } from "../../blueprints/social/weekly-planning/posts"
import { useEffect, useRef, useState } from "react"
import { currentWeek, displayDate } from "../../application/dashboard/model"
import { type PlanningRun, type PlanningView } from "../../blueprints/social/weekly-planning/model"
import type { AudienceRef } from "../../blueprints/social/audience"
import { ContextNoteButton } from "./contextual-notes"

const biasLabels = { balanced: "დაბალანსებული ახსნა", moreExplanatory: "უკეთ გაგების დახმარება", moreDecisionOriented: "არჩევანში დახმარება", moreTrustFocused: "ნდობის საფუძვლის გაძლიერება", morePractical: "პრაქტიკული ნაბიჯის გარკვევა" }
const statusLabels = { queued: "მზადდება", running: "მზადდება", ready: "განსახილველია", failed: "დროებით შეჩერებულია", approved: "დადასტურებულია", changesRequested: "დაზუსტება მოითხოვეთ", superseded: "წინა ვერსია" }
const checkLabels = { brandSpecificity: "თქვენი ბიზნესის სპეციფიკა", focusCoherence: "ერთი მიზანი, განსხვავებული როლები", voiceCompatibility: "ბრენდის ხმა და საზღვრები", evidenceDiscipline: "რისი მტკიცების საფუძველი გვაქვს", priorityResponse: "როგორ გავითვალისწინეთ თქვენი პრიორიტეტი" }

function audience(run: PlanningRun, ref: AudienceRef) {
  return run.payload.basis.payload.landscape?.entries.find((e) => e.source === ref.source && e.audience.id === ref.id)?.audience
}
function PlanReport({ run }: { run: PlanningRun }) {
  const p = run.payload
  const plan = p.plan!
  const strategic = p.socialStrategy?.payload.proposal
  const selectedGoals = p.basis.payload.goals.filter((g) => p.basis.payload.feedback.selectedGoalIds?.includes(g.id))
  const alignedGoals = selectedGoals.filter((_, i) => p.review?.brandGoalKeys.includes(`g${i + 1}`))
  const primary = audience(run, plan.audienceFocus.primary)
  return <div className="wp-report">
    <section className="wp-objective"><div className="wp-kicker"><span className="wp-dot" /><span>{statusLabels[run.status]}</span><span>ვერსია {run.version}</span></div><p className="wp-eyebrow">ამ კვირის მთავარი ამოცანა</p><h2>{plan.objective.objective}</h2><p className="wp-objective-reason">{plan.objective.rationale}</p><ContextNoteButton type="weekly_objective" id="objective" label="კვირის მთავარი ამოცანა" version={run.updatedAt} runId={run.id} data={{ objective: plan.objective.objective, rationale: plan.objective.rationale }} /><div className="wp-goal-link"><span>ემსახურება ბრენდის მიზანს</span>{strategic ? <strong>{strategic.objective}</strong> : <span>ისტორიული გეგმა · მოქმედი სოციალური სტრატეგია ჯერ არ იყო დადგენილი.</span>}{!strategic ? alignedGoals.map((g) => <strong key={g.id}>{g.title}</strong>) : null}</div></section>
    <section className="wp-executive-focus"><h3>ვისთან გვინდა პროგრესი</h3><p>{primary?.name ?? "აუდიტორიის დეტალი სრულ გეგმაში ნახეთ"}</p><ContextNoteButton type="audience_focus" id={`${plan.audienceFocus.primary.source}:${plan.audienceFocus.primary.id}`} label="კვირის აუდიტორიული ფოკუსი" version={run.updatedAt} runId={run.id} data={{ primary: plan.audienceFocus.primary, name: primary?.name ?? null, rationale: plan.audienceFocus.rationale }} />{p.review?.progressSignals.length ? <><h3>რას დავაკვირდებით</h3><ul>{p.review.progressSignals.map((signal, index) => <li key={signal}>{signal}<br /><ContextNoteButton type="progress_signal" id={`signal-${index + 1}`} label={`პროგრესის ნიშანი ${index + 1}`} version={run.updatedAt} runId={run.id} data={{ signal }} /></li>)}</ul></> : null}</section>
    <section className="wp-directions"><div className="wp-section-label"><span>02</span><div><p className="wp-eyebrow">თითოეულ მიმართულებას თავისი საქმე აქვს</p><h2>რით მივალთ ამ მიზნამდე</h2></div><span className="wp-count">{plan.contentDirections.length} მიმართულება</span></div><div className="wp-direction-list">{plan.contentDirections.map((d) => { const primary = audience(run, d.audienceDirection.primaryAudience); const profile = p.basis.payload.profiles.find((profile) => profile.audience.source === d.audienceDirection.primaryAudience.source && profile.audience.id === d.audienceDirection.primaryAudience.id); return <article className="wp-direction" key={d.id}><span className="wp-direction-number">{String(d.order + 1).padStart(2, "0")}</span><div><h3>{d.direction}</h3><p className="wp-direction-purpose">{d.purpose}</p><ContextNoteButton type="content_direction" id={d.id} label={`კონტენტის მიმართულება: ${d.direction}`} version={run.updatedAt} runId={run.id} data={{ direction: d.direction, purpose: d.purpose, rationale: d.rationale, order: d.order }} /><div className="wp-direction-tags"><span>{primary?.name}</span><span>{biasLabels[d.audienceDirection.bias]}</span></div><details className="wp-details"><summary>რატომ ეს მიმართულება და როგორ უნდა გაიჟღეროს <span aria-hidden="true">+</span></summary><p>{d.rationale}</p>{profile ? <><h4>კომუნიკაციის მიდგომა</h4><p>{profile.communicationGoal}</p><ul>{profile.preferredFraming.map((f) => <li key={f}>{f}</li>)}</ul></> : null}{d.audienceDirection.secondaryAudiences.length ? <p><strong>ასევე გამოსადეგია:</strong> {d.audienceDirection.secondaryAudiences.map((ref) => audience(run, ref)?.name).join(" · ")}</p> : null}</details></div></article> })}</div><p className="wp-caption">ეს მიმართულებები კონტენტის მომზადების საფუძველია. კონკრეტული პოსტები და შეთავაზებული დღეები კონტენტის ტაბში ჩანს.</p></section>
    <details className="brief-details"><summary>გეგმის სრული საფუძველი · მონაცემები, აუდიტორია, ხმა და ექსპერიმენტი</summary><div className="wp-report-detail">
    <section className="ws-card wp-evidence"><h3>რა მონაცემს დაეყრდნო ეს კვირა</h3>{p.evidence?.map((e) => <article key={e.week}><strong>{e.week} · {e.availability === "available" ? "დაკვირვებები ხელმისაწვდომია" : "შედეგები უცნობია"}</strong>{e.execution.map((v) => <p key={v}>{v}</p>)}{e.observations.map((o, i) => <p key={i}>{o.observation} · წყარო: {o.source}</p>)}{e.unknowns.map((v) => <p key={v}>{v}</p>)}</article>) ?? <p>ძველი გეგმა: შედეგების გამოყენების ჩანაწერი არ არის.</p>}</section>
    <section className="wp-focus"><div className="wp-section-label"><span>01</span><div><p className="wp-eyebrow">ამ კვირაში ვისთან გვინდა პროგრესი</p><h2>ვიწრო ფოკუსი. მკაფიო მიზეზი.</h2></div></div><div className="wp-focus-grid"><article><span className="wp-card-label">მთავარი აუდიტორია</span><h3>{primary?.name}</h3><p>{primary && "buyingSituation" in primary ? primary.buyingSituation : primary?.description}</p>{primary && "currentNeed" in primary ? <p className="wp-need"><strong>სჭირდება:</strong> {primary.currentNeed}</p> : null}</article>{plan.audienceFocus.secondary.map((ref) => { const a = audience(run, ref); return <article className="wp-secondary" key={ref.id}><span className="wp-card-label">დამატებითი აუდიტორია</span><h3>{a?.name}</h3><p>{a && "buyingSituation" in a ? a.buyingSituation : a?.description}</p></article> })}</div><p className="wp-focus-reason">{plan.audienceFocus.rationale}</p><small>ეს ამ კვირის არჩევანია. ბრენდის დანარჩენი აუდიტორიები შენარჩუნებულია.</small></section>
    <div className="wp-lower-grid"><section className="wp-omissions"><p className="wp-eyebrow">ფოკუსს არჩევანი იცავს</p><h2>რას არ ვაქცევთ ამ კვირის პრიორიტეტად</h2><ul>{plan.objective.deliberateOmissions.map((item) => <li key={item}>{item}</li>)}</ul></section><section className="wp-signals"><p className="wp-eyebrow">შემდეგ რა უნდა დავაკვირდეთ</p><h2>პროგრესის ნიშნები</h2><ul>{p.review?.progressSignals.map((signal) => <li key={signal}>{signal}</li>)}</ul><small>ეს დაგეგმილი დაკვირვების ნიშნებია; გაზომილი მონაცემები შედეგების გვერდზე ჩანს.</small></section></div>
    <section className="wp-envelope"><p className="wp-eyebrow">ბრენდის ხმა ყველა მიმართულებაში</p><h2>იგივე ხმა. ამ კვირის ამოცანაზე მორგებული.</h2><div className="wp-tone-tags">{p.basis.payload.envelope!.toneRange.map((tone) => <span key={tone}>{tone}</span>)}</div><p>{p.review?.checks.voiceCompatibility}</p><details className="wp-details"><summary>საკომუნიკაციო წესები, რომლებსაც გეგმა ეყრდნობა</summary><ul>{p.basis.payload.envelope!.framingRules.map((r) => <li key={r}>{r}</li>)}</ul><h3>რა უნდა ავირიდოთ</h3><ul>{p.basis.payload.envelope!.avoid.map((r) => <li key={r}>{r}</li>)}</ul></details></section>
    <section className="wp-experiment"><div><p className="wp-eyebrow">რას ვსწავლობთ მიზანმიმართულად</p><h2>{plan.experimentDecision.decision === "experiment" ? "ერთი შეზღუდული ექსპერიმენტი" : "ამ კვირას ექსპერიმენტს არ ვამატებთ"}</h2><p>{plan.experimentDecision.rationale}</p></div>{plan.experimentDecision.experiment ? <dl>{[{ label: "ჰიპოთეზა", value: plan.experimentDecision.experiment.hypothesis }, { label: "რას ვცვლით", value: plan.experimentDecision.experiment.variable }, { label: "რას ვადარებთ", value: plan.experimentDecision.experiment.comparison }, { label: "რას დავაკვირდებით", value: plan.experimentDecision.experiment.learningSignal }, { label: "საზღვრები", value: plan.experimentDecision.experiment.guardrails.join(" · ") }].map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl> : null}</section>
    <details className="wp-quality wp-details"><summary>გეგმის შესაბამისობის შემოწმება <span aria-hidden="true">+</span></summary>{p.review ? Object.entries(p.review.checks).map(([key, value]) => <div key={key}><h3>{checkLabels[key as keyof typeof checkLabels]}</h3><p>{value}</p></div>) : null}<p>საფუძველი დადასტურებულია {displayDate(p.basis.confirmedAt, { year: "numeric" })}. <Link href="/workspace/brand">ბრენდის ხედვის ნახვა ↗</Link></p></details>
    </div></details>
  </div>
}

export function WeeklyPlanningClient({ initial, initialPriority, brandId, ownerId, week, mode = "week" }: { initial: PlanningView; initialPriority: string; brandId: string; ownerId: string; week: string; mode?: "week" | "content" }) {
  const [view, setView] = useState(initial)
  const [priority, setPriority] = useState(initial.run?.payload.priority ?? initialPriority)
  const [note, setNote] = useState("")
  const [revising, setRevising] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [restored, setRestored] = useState<string | null>(null)
  const requestId = useRef<string>(crypto.randomUUID())
  const wakeAt = useRef(0)
  const run = view.run
  const runId = run?.id
  const planningWorking = run?.status === "queued" || run?.status === "running"
  const postsWorking = view.posts?.status === "queued" || view.posts?.status === "running"
  const working = planningWorking || postsWorking
  const draftKey = `unda-weekly-draft-v1:${ownerId}:${brandId}:${week}:${run?.version ?? "new"}`
  const url = `/api/weekly-planning?brand=${encodeURIComponent(brandId)}&week=${week}`
  const pendingPosts = view.preparation?.filter(t => !t.answer).flatMap(t => t.postKeys) ?? []
  const blocking = (run?.payload.review?.concerns.some((c) => c.severity === "blocking") ?? false) || (view.posts?.payload.review?.issues.some((i) => i.severity === "blocking") ?? false)
  const postsReady = view.posts?.status === "ready" && !(view.posts.payload.heldConcepts?.length && !view.posts.payload.outline?.posts.length)
  const contentApproved = run?.status === "approved" && Boolean(view.posts?.approvedAt)

  useEffect(() => {
    const controller = new AbortController()
    const refresh = () => { void fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => { if (response.ok) { const latest = await response.json() as PlanningView; if (!controller.signal.aborted) setView(latest) } }).catch(() => {}) }
    window.addEventListener("unda:notes-changed", refresh)
    return () => { controller.abort(); window.removeEventListener("unda:notes-changed", refresh) }
  }, [url])

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      try { const raw = localStorage.getItem(draftKey); if (raw) { const data = JSON.parse(raw); if (typeof data.priority === "string" && data.priority.length <= 1200) setPriority(data.priority); if (typeof data.note === "string" && data.note.length <= 2000) { setNote(data.note); setRevising(Boolean(data.note)) } } } catch { /* Server plan is authoritative. */ }
      setRestored(draftKey)
    })
    return () => { active = false }
  }, [draftKey])
  useEffect(() => {
    if (restored !== draftKey) return
    try { localStorage.setItem(draftKey, JSON.stringify({ priority, note })) } catch { /* Input remains in the current form. */ }
  }, [draftKey, restored, priority, note])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const response = await fetch(url, { cache: "no-store" })
        if (!response.ok) throw Error()
        const latest = await response.json() as PlanningView
        if (!active) return
        setView(latest); setError("")
        const current = latest.run
        const postBatch = latest.posts
        const postsNeedWake = postBatch?.status === "queued" || (postBatch?.status === "running" && postBatch.leaseUntil && Date.parse(postBatch.leaseUntil) < Date.now())
        if (current && (current.status === "queued" || (current.status === "running" && current.leaseUntil && Date.parse(current.leaseUntil) < Date.now()) || postsNeedWake) && Date.now() - wakeAt.current > 12_000) {
          wakeAt.current = Date.now()
          await fetch("/api/weekly-planning", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "resume", id: current.id, version: current.version }) })
        }
      } catch { if (active) setError("კავშირი დროებით გაწყდა. გეგმის შენახულ მდგომარეობას ხელახლა შევამოწმებთ.") }
      if (active) timer = setTimeout(poll, working ? 3500 : 15000)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [working, runId, url])

  async function action(kind: "start" | "revise" | "approve" | "retry" | "posts" | "retry-posts" | "retry-held" | "repair-posts" | "cadence" | "preparation" | "resume", revisionNote = note, cadence?: PostCadence, preparation?: PreparationResponse) {
    if (week !== currentWeek()) { setError("ახალი სამუშაო მხოლოდ მიმდინარე კვირისთვის მზადდება. არჩეული კვირა ისტორიად რჩება."); return }
    setBusy(true); setError("")
    try {
      const generating = kind === "start" || kind === "revise" || kind === "cadence"
      const response = await fetch("/api/weekly-planning", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: kind, ...(kind === "retry-held" ? { heldAt: view.posts?.updatedAt } : {}), ...preparation, id: generating ? requestId.current : run?.id, version: run?.version, brandId, week, priority, ...(kind === "revise" || kind === "cadence" ? { parentId: run?.id, parentVersion: run?.version, revisionNote, cadence } : {}) }) })
      const data = await response.json() as PlanningView & { message?: string }
      if (!response.ok) {
        if (response.status === 409) { const fresh = await fetch(url, { cache: "no-store" }); if (fresh.ok) setView(await fresh.json()); requestId.current = crypto.randomUUID() }
        throw Error(data.message ?? "გეგმის შენახვა ვერ დასრულდა.")
      }
      if (kind === "preparation" || kind === "resume") { setView(data); return }
      try { localStorage.removeItem(draftKey) } catch {}
      requestId.current = crypto.randomUUID(); setView(data); setNote(""); setRevising(false)
    } catch (e) { setError(e instanceof Error ? e.message : "მოქმედება ვერ დასრულდა.") }
    finally { setBusy(false) }
  }

  if (!view.basis) return <section className="wp-start"><p className="wp-eyebrow">გეგმას ძლიერი საფუძველი სჭირდება</p><h2>ჯერ ბოლომდე გავიცნოთ თქვენი ბრენდი.</h2><p>კვირის გეგმა დაეყრდნობა დადასტურებულ საქმიანობას, აუდიტორიებს, მიზნებსა და კომუნიკაციის ჩარჩოს.</p><Link className="wp-button" href={`/onboarding?brand=${encodeURIComponent(brandId)}`}>ბრენდის გაცნობის დასრულება →</Link></section>
  if (!run && week !== currentWeek()) return <section className="wp-start"><h2>ამ კვირის გეგმა არ არის შენახული.</h2><p>დეტალურ გეგმას მხოლოდ მიმდინარე კვირისთვის ვამზადებთ.</p><Link className="wp-button" href="/workspace/week">მიმდინარე კვირაზე დაბრუნება →</Link></section>
  return <div className="wp-app">
    {error ? <p className="wp-error" role="alert">{error}</p> : null}
    {!run && mode === "content" ? <section className="wp-start"><h2>ამ კვირის კონტენტი ჯერ არ მომზადებულა.</h2><p>ჯერ კვირის გეგმა შექმენით. პოსტების მომზადება შემდეგ ავტომატურად დაიწყება.</p><Link className="wp-button" href={`/workspace/week?week=${week}`}>კვირის გეგმის შექმნა →</Link></section> : null}
    {!run && mode === "week" ? <section className="wp-start"><div><p className="wp-eyebrow">ბრენდის ცოდნიდან — ამ კვირის არჩევანამდე</p><h2>რა უნდა მივაღწიოთ<br />ამ კვირის კომუნიკაციით?</h2><p>შეთანხმებული სტრატეგიიდან და ხელმისაწვდომი შედეგებიდან ავირჩევთ კვირის მიზანს. შემდეგ განვსაზღვრავთ, რა კონტენტი და რა რაოდენობით სჭირდება ამ მიზანს.</p><div className="wp-foundation-chips"><span>{view.basis.payload.landscape?.entries.filter((e) => e.influence !== "none").length} აუდიტორიული სიტუაცია</span><span>ერთი შეთანხმებული სოციალური მიზანი</span><span>შენახული კომუნიკაციის ჩარჩო</span></div><Link className="wp-text-link" href="/workspace/brand">რას ვეყრდნობით ↗</Link></div><form onSubmit={(e) => { e.preventDefault(); void action("start") }}><label htmlFor="wp-priority">ამ კვირაში რამეს განსაკუთრებული ყურადღება სჭირდება?</label><textarea id="wp-priority" rows={5} maxLength={1200} value={priority} onChange={(e) => setPriority(e.target.value)} placeholder="მაგ. ახალი შეთავაზება გვაქვს, ან ხშირად გვიმეორებენ ერთსა და იმავე კითხვას…" /><p>სურვილისამებრ. თუ პრიორიტეტს არ მიუთითებთ, კვირას შეთანხმებული სოციალური მიზნის მიხედვით დავგეგმავთ.</p><button className="wp-button" disabled={busy}>{busy ? "ვიწყებთ…" : "შემომთავაზე კვირის გეგმა →"}</button><small>ჯერ გეგმას განიხილავთ და დაადასტურებთ.</small></form></section> : null}
    {view.stale ? <section className="wp-notice"><h2>ბრენდის ცოდნა ან სოციალური სტრატეგია განახლდა.</h2><p>ახალი ვერსია უკვე გაითვალისწინებს თქვენს ბოლო დაზუსტებებს. ძველი გეგმა ისტორიაში დარჩება.</p>{!working ? <button className="wp-button wp-button-outline" disabled={busy} onClick={() => void action("revise", "გეგმა განაახლე ბრენდის ბოლო დადასტურებული ცოდნისა და არჩეული მიზნების მიხედვით.")}>გეგმის ახალ ცოდნაზე განახლება</button> : null}</section> : null}
    {planningWorking && run ? <section className="wp-progress" aria-live="polite"><p className="wp-eyebrow">შეთანხმებული სტრატეგიიდან — მიმდინარე კვირამდე</p><h2>ვადგენთ ამ კვირის გეგმას.</h2><p>ვითვალისწინებთ ბრენდის ცოდნას, სტრატეგიულ მიზანს და ხელმისაწვდომ დაკვირვებებს.</p><p>{run.status === "queued" ? "მოთხოვნა შენახულია და შესრულებას ელოდება." : "გეგმის მომზადება მიმდინარეობს…"} გვერდის განახლება პროცესს თავიდან არ დაიწყებს.</p></section> : null}
    {run?.status === "failed" ? <section className="wp-error"><h2>გაგრძელება შენახული ეტაპიდან შეგვიძლია.</h2><p>{run.error}</p><button className="wp-button" disabled={busy} onClick={() => void action("retry")}>ამ ეტაპის ხელახლა ცდა</button><button className="wp-text-link" onClick={() => setRevising(true)}>პრიორიტეტის დაზუსტება</button></section> : null}
    {run?.payload.review?.concerns.length ? <section className="wp-concerns"><h2>{blocking ? "დადასტურებამდე დასაზუსტებელია" : "რა გავითვალისწინოთ მომზადებისას"}</h2>{run?.payload.review.concerns.map((c, i) => <article key={i}><span>{c.severity === "blocking" ? "დასაზუსტებელია" : "გასათვალისწინებელია"}</span><p>{c.message}</p>{c.directionKeys.length ? <small>მიმართულებები: {c.directionKeys.map((key) => key.slice(1)).join(", ")}</small> : null}</article>)}</section> : null}
    {mode === "content" && run?.payload.plan && !planningWorking ? <WeeklyPreparation view={view}
      disabled={busy || week !== currentWeek() || view.stale || revising}
      onSave={answer => void action("preparation", note, undefined, answer)} /> : null}
    {run?.payload.plan && !planningWorking ? <>{mode === "content" ? <WeeklyPostsClient run={run} batch={view.posts} assets={view.assets ?? []} pendingPosts={pendingPosts} onAssets={assets => {
      setView(v => ({ ...v, assets }))
      if (view.preparation?.length) void action("resume")
    }} onStart={() => void action("posts")} onRetry={() => void action("retry-posts")} onRetryHeld={() => void action("retry-held")} onRepair={() => void action("repair-posts")} busy={busy} readOnly={week !== currentWeek()} /> : <><PlanReport run={run} /><WeeklyCadenceClient key={run.id} batch={view.posts} week={week} busy={busy} blocked={week !== currentWeek() || view.stale || Boolean(run.payload.review?.concerns.some((c) => c.severity === "blocking"))} onSave={(cadence) => action("cadence", note, cadence)} onStart={() => void action("posts")} onRetry={() => void action("retry-posts")} /></>}<WeeklyVideoStatus brand={run.brandId} motion={view.motion} approved={contentApproved}
      count={view.posts?.payload.outline?.posts.filter(p=>canGenerateVideo(p,run.payload.production,run.payload.basis.payload.understanding)).length??0} />
      <section className="wp-review-actions"><div><p className="wp-eyebrow">{contentApproved ? "გადაწყვეტილება შენახულია" : "თქვენი ხედვა გეგმას ასრულებს"}</p><h2>{contentApproved ? "ამ კვირის გეგმა დადასტურებულია." : "კვირის მიმართულება და კონტენტი განვიხილოთ."}</h2><p>{contentApproved ? "გეგმა და ტექსტები შენახულია. გამოსახულებები და გამოქვეყნების განრიგი კონტენტის გვერდზე ნახეთ." : "დადასტურება შეინახავს გეგმასა და მომზადებულ ტექსტებს. გამოქვეყნებისთვის ჯერ ვიზუალები და ანგარიშების დაკავშირებაა საჭირო."}</p></div><div>{week === currentWeek() && mode === "content" && ["ready", "approved"].includes(run.status) && !contentApproved ? <button className="wp-button" disabled={busy || blocking || pendingPosts.length > 0 || view.stale || revising || !postsReady} onClick={() => void action("approve")}>{busy ? "ინახება…" : "ვადასტურებ კვირის გეგმას →"}</button> : null}{mode === "week" ? <Link className="wp-button" href={`/workspace/content?week=${week}`}>პოსტების განხილვა →</Link> : <Link className="wp-text-link" href={`/workspace/week?week=${week}`}>კვირის მიზანი და რაოდენობის შეცვლა ↗</Link>}<button className="wp-button wp-button-outline" disabled={week !== currentWeek() || busy || planningWorking} onClick={() => setRevising(!revising)}>{revising ? "დაზუსტების დახურვა" : "გეგმის დაზუსტება"}</button></div></section></> : null}
    {revising && run && !planningWorking ? <form className="wp-revision" onSubmit={(e) => { e.preventDefault(); void action("revise") }}><h2>რა უნდა შეიცვალოს გეგმაში?</h2><label htmlFor="wp-revision-note">თქვენი დაზუსტება<textarea id="wp-revision-note" required minLength={10} maxLength={2000} rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="მაგ. ამ კვირაში ჯერ შეთავაზების განსხვავება უნდა ავხსნათ; პროცესის დეტალებზე შემდეგ გადავიდეთ." /></label><label htmlFor="wp-revised-priority">კვირის პრიორიტეტი<textarea id="wp-revised-priority" maxLength={1200} rows={3} value={priority} onChange={(e) => setPriority(e.target.value)} /></label><p>ახალი ვერსია თქვენს შენიშვნასა და მიმდინარე ბრენდის ცოდნას დაეყრდნობა. წინა დადასტურებული გეგმა ახალი ვერსიის დადასტურებამდე შენარჩუნდება.</p><button className="wp-button" disabled={busy}>დაზუსტებული გეგმის მომზადება →</button></form> : null}
    {view.approved && view.approved.id !== run?.id ? <details className="wp-previous wp-details"><summary>წინა დადასტურებული გეგმა კვლავ შენახულია · ვერსია {view.approved.version}</summary><h3>{view.approved.payload.plan?.objective.objective}</h3><ol>{view.approved.payload.plan?.contentDirections.map((d) => <li key={d.id}>{d.direction}</li>)}</ol>{mode === "content" && view.approvedPosts ? <WeeklyPostsClient run={view.approved} batch={view.approvedPosts} assets={view.approvedAssets ?? []} onAssets={() => {}} onStart={() => {}} onRetry={() => {}} busy={false} readOnly /> : null}</details> : null}
    {view.history.length > 1 ? <details className="wp-history wp-details"><summary>გეგმის ვერსიები და გადაწყვეტილებები</summary>{view.history.map((item) => <article key={item.id}><span>ვერსია {item.version} · {statusLabels[item.status]}</span><time dateTime={item.updatedAt}>{displayDate(item.updatedAt, { hour: "2-digit", minute: "2-digit" })}</time><p>{item.objective ?? "გეგმის მომზადება"}</p></article>)}</details> : null}
  </div>
}
