import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"

test("cabinet research is opt-in, versioned, separated by brand, and ends at reviewed drafts", async t => {
  const { window: w } = new JSDOM("<div id='root'></div>", { url: "https://app.unda.pro/cabinet" })
  const doc = w.document
  const calls: FormData[] = []
  const view: StudioSnapshot = { token: "s0", week: "2026-12-21", study: null, strategy: null, plan: null, posts: null }
  const timers = new Set<() => void>()
  const nativeTimer = setTimeout, nativeClear = clearTimeout
  const inflight: AbortSignal[] = []
  let conflict = false, hold = false
  let complete: (() => void) | undefined
  const globals = {
    window: w, document: doc, navigator: w.navigator, self: w, FormData: w.FormData, IS_REACT_ACT_ENVIRONMENT: true,
    setTimeout(fn: () => void, ms: number, ...args: unknown[]) {
      if (ms !== 16_000) return nativeTimer(fn, ms, ...args)
      timers.add(fn)
      return fn
    },
    clearTimeout(handle: ReturnType<typeof setTimeout> | (() => void)) {
      if (typeof handle === "function") timers.delete(handle)
      else nativeClear(handle)
    },
    async fetch(url: string, { body, method, signal }: { body: FormData; method: string; signal: AbortSignal }) {
      assert.equal(url, "/cabinet/brand")
      assert.equal(method, "POST")
      calls.push(body)
      if (hold) {
        inflight.push(signal)
        const stale = Response.json(view)
        return new Promise<Response>(resolve => { complete = () => resolve(stale) })
      }
      return conflict ? Response.json({ message: "კვირა შეიცვალა." }, { status: 409 }) : Response.json(view)
    },
  }
  const original = Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const)
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const root = createRoot(doc.getElementById("root")!)
  t.after(async () => {
    await act(async () => root.unmount())
    w.close()
    for (const [key, d] of original) if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key)
  })
  const render = async (brandId: string, enabled: boolean) =>
    act(async () => root.render(createElement(StrictMode, null, createElement(ResearchStudio, { brandId, enabled, tab: "content" }))))
  const settle = async () => act(async () => { await new Promise(resolve => nativeTimer(resolve, 15)) })
  const click = async (s: string) => act(async () => doc.querySelector<HTMLElement>(s)!.click())
  const submit = () => click("button[type=submit]")
  const toggle = () => click("button[aria-expanded]")
  const check = (action: string, expected: string | null = null) => {
    const body = calls.at(-1)!
    assert.equal(body.get("action"), "studio." + action)
    assert.equal(body.get("expected"), expected)
    assert.equal(body.get("id"), "b1")
    return body
  }

  await render("b1", true)
  await settle()
  assert.equal(calls.length, 0)
  await toggle()
  await settle()
  assert.equal(calls.length, 1)
  check("read")
  doc.querySelector<HTMLSelectElement>("select")!.value = "en"
  view.study = { id: "study", revision: 1, status: "queued", summary: "", questions: [], prices: 2, goals: [], error: null }
  view.token = "s1"
  await submit()
  assert.equal(check("start").get("language"), "en")
  assert.equal(timers.size, 1)
  view.study.status = "ready"
  view.study.goals = [{ id: "a", title: "ერთი" }, { id: "b", title: "ორი" }]
  await act(async () => { for (const fn of [...timers]) { timers.delete(fn); fn() } })
  check("read")
  assert.equal(timers.size, 0)
  await click("input[value=a]")
  await click("input[value=b]")
  view.study.status = "confirmed"
  view.token = "s2"
  await submit()
  assert.deepEqual(check("confirm", "s1").getAll("goal"), ["a", "b"])
  view.strategy = { id: "str", revision: 1, status: "failed", objective: "მიზანი", rationale: "", error: "შეჩერდა" }
  view.token = "s3"
  await submit()
  check("strategy", "s2")
  view.strategy.status = "proposed"
  view.token = "s4"
  await submit()
  check("retry", "s3")
  const edit="form .cab-tool"
  const before=calls.length
  assert.equal(doc.querySelector(edit)?.textContent,"მინდა დავაზუსტო")
  await click(edit)
  assert.equal(doc.querySelector("button[type=submit]")?.textContent,"სტრატეგიის გადახედვა")
  assert.equal(doc.querySelectorAll("form textarea").length,1)
  assert.doesNotMatch(doc.body.textContent,/ვეთანხმები სტრატეგიას/)
  doc.querySelector("textarea")!.value="             "
  await submit()
  assert.match(doc.querySelector("[role=alert]")!.textContent,/10-დან/)
  await click(edit)
  assert.equal(calls.length,before)
  assert.equal(doc.querySelector("form textarea"),null)
  await click(edit)
  const statement="სახელოსნო თებერვალში იხსნება."
  doc.querySelector("textarea")!.value=statement
  view.strategy={...view.strategy,revision:2,id:"revised",status:"queued",objective:"",
    clarification:{statement,receivedAt:"2026-12-21T10:00:00Z",previous:{revision:1,objective:"ძველი მიზანი",rationale:""}}}
  view.token="s4-queued"
  await submit()
  assert.equal(check("revise","s4").get("comment"),statement)
  assert.match(doc.body.textContent,/დაზუსტება მივიღეთ/)
  assert.match(doc.body.textContent,/ძველი მიზანი/)
  assert.equal(doc.querySelector("button[type=submit]"),null)
  view.token="s4-review"
  view.strategy={...view.strategy,status:"proposed",objective:"ახალი მიზანი",
    advice:{revisionSummary:"ახალი გარემოება.",spend:"საცდელი ხარჯი",reviewWhen:"მომავალ კვირას"}}
  await act(async () => { for (const fn of [...timers]) { timers.delete(fn); fn() } })
  check("read")
  assert.match(doc.body.textContent.replace(/\s+/g," "),/ახალი გარემოება.*ახალი მიზანი.*სახელოსნო თებერვალში იხსნება.*წინა შეთავაზება.*ძველი მიზანი/)
  assert.equal(calls.filter(f=>f.get("action")==="studio.accept").length,0)
  view.strategy.status = "approved"
  view.token = "s5"
  await submit()
  assert.equal(check("accept", "s4-review").has("comment"),false)
  doc.querySelector("textarea")!.value = "შერჩევა"
  view.plan = { id: "p", version: 1, status: "ready", objective: "კვირა", directions: ["ერთხელ"], error: null }
  view.token = "s6"
  await submit()
  assert.equal(check("week", "s5").get("priority"), "შერჩევა")
  conflict = true
  await submit()
  check("posts", "s6")
  assert(doc.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled)
  assert.equal(doc.querySelector("[role=alert]")!.textContent, "კვირა შეიცვალა.")
  conflict = false
  await click(".cab-tool")
  check("read")
  view.posts = { status: "running", items: [], tasks: [], notes: [], error: null }
  await submit()
  check("posts", "s6")
  assert.equal(timers.size, 1)
  await toggle()
  assert.equal(timers.size, 0)
  view.posts = { status: "ready", items: [{ title: "სათაური", date: "2026-12-23", channel: "instagram", copy: "ასლი", visual: "ორიგინალი" }],
    tasks: ["გადაამოწმე"], notes: ["შენიშვნა"], error: null }
  await toggle()
  await settle()
  for (const word of ["სათაური", "ასლი", "ორიგინალი", "გადაამოწმე", "შენიშვნა"]) assert(doc.body.textContent.includes(word))
  assert.equal(doc.querySelector("button[type=submit]"), null)
  hold = true
  await click(".cab-tool")
  hold = false
  view.posts = null
  await render("b2", false)
  await settle()
  assert(inflight[0]?.aborted)
  await act(async () => { complete!() })
  assert(!doc.body.textContent.includes("სათაური"))
  assert(doc.body.textContent.includes("მიუწვდომელია"))
  assert.equal(calls.at(-1)!.get("id"), "b2")
  assert.equal(doc.querySelector("button[type=submit]"), null)
})

test("paid research waits for a deliberate start, then shows all three specialists before confirmation", async t => {
  const { window: w } = new JSDOM("<div id='root'></div>", { url: "https://app.unda.pro/cabinet?tab=brand" })
  const doc = w.document
  const calls: FormData[] = []
  const view: StudioSnapshot = {
    token: "no-links", week: "2026-12-21", strategy: null, plan: null, posts: null,
    intake: { active: [], previous: true, changed: false },
    study: { id: "s", revision: 1, status: "ready", summary: "old draft", questions: [], goals: [], prices: 0, error: null },
    undo: "study",
  }
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [key,value] of Object.entries({
    window: w, document: doc, navigator: w.navigator, self: w, FormData: w.FormData, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, {body}: {body: FormData}) => {
      assert.equal(url, "/cabinet/brand")
      calls.push(body)
      return Response.json(view)
    },
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const root = createRoot(doc.getElementById("root")!)
  t.after(async () => {
    await act(async () => root.unmount())
    w.close()
    for (const [key,d] of previous) if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key)
  })
  await act(async () => root.render(createElement(ResearchStudio,
    { brandId: "rodo", brandName: "RODO", enabled: true, inline: true, tab: "brand" })))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  const connections = ".rs-intake a[href='/cabinet?tab=connections']"
  assert.equal(doc.querySelector(connections)?.textContent, "გვერდების დაკავშირება")
  assert.equal(doc.querySelectorAll(".rs-intake li").length, 3)
  assert.equal(doc.querySelector(".rs-intake button, .rs-check, form, .rs-progress"), null)
  assert.match(doc.body.textContent, /წინა კვლევა შენახულია/)
  assert.doesNotMatch(doc.body.textContent, /old draft/)
  view.intake = { active: ["facebook"], changed: true, previous: true }
  view.token = "fb-only"
  await act(async () => { w.dispatchEvent(new w.PageTransitionEvent("pageshow", {persisted: true})) })
  assert.equal(doc.querySelector(connections)?.textContent, "კავშირების მართვა")
  assert.equal(doc.querySelectorAll(".rs-intake li.rs-connected").length, 1)
  assert.equal(doc.querySelector(".rs-connected strong")?.textContent, "Facebook")
  assert.match(doc.body.textContent, /კავშირები შეიცვალა/)
  assert.deepEqual(calls.map(body => body.get("action")), ["studio.read", "studio.read"])
  const start = doc.querySelector<HTMLButtonElement>(".rs-intake button")!
  assert.equal(start.textContent, "კვლევის დაწყება")
  delete view.intake
  delete view.undo
  view.token = "running"
  view.study = { ...view.study!, revision: 2, status: "running", stage: "specialists", summary: "" }
  await act(async () => start.click())
  assert.deepEqual(Object.fromEntries(calls.at(-1)!), { id: "rodo", action: "studio.start", expected: "fb-only", language: "ka" })
  assert.match(doc.body.textContent, /სპეციალისტები აფასებენ/)
  assert.equal(doc.querySelector("form"), null)
  view.token = "review"
  view.study = { ...view.study, status: "ready", summary: "წარდგენა" }
  view.channelStudy = {
    active: ["facebook"], key: "abc", status: "ready",
    reports: (["facebook","instagram","linkedin"] as const).map(channel => ({
      channel, connected: channel === "facebook", summary: channel + " შეფასება", advice: channel + " რჩევა",
      evidence: channel + " წყარო", unknown: channel + " კითხვა",
    })),
  }
  assert.equal(doc.querySelector(".rs-toolbar button"),null)
  await act(async () => {w.dispatchEvent(new w.PageTransitionEvent("pageshow",{persisted:true}))})
  const reports = Array.from(doc.querySelectorAll(".rs-networks article"))
  assert.equal(reports.length, 3)
  assert.equal(doc.querySelectorAll(".rs-networks .rs-connected").length, 1)
  const confirm = doc.querySelector<HTMLButtonElement>("button[type=submit]")!
  assert.equal(confirm.textContent, "კვლევას ვადასტურებ")
  for (const [index, el] of reports.entries()) {
    assert(el.compareDocumentPosition(confirm) & w.Node.DOCUMENT_POSITION_FOLLOWING)
    const row = view.channelStudy.reports[index]!
    for(const value of [row.summary, row.advice, row.evidence, row.unknown]) assert(el.textContent?.includes(value))
  }
  assert.equal(calls.filter(body=>body.get("action")!=="studio.read").length, 1)
})
