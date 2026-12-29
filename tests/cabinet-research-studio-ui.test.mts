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
      if (ms !== 16_000 && ms !== 4_000) return nativeTimer(fn, ms, ...args)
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
    act(async () => root.render(createElement(StrictMode, null, createElement(ResearchStudio, { brandId, enabled, tab: "strategy" }))))
  const settle = async () => act(async () => { await new Promise(resolve => nativeTimer(resolve, 15)) })
  const click = async (s: string) => act(async () => doc.querySelector<HTMLElement>(s)!.click())
  const primary=".rs-session > form button[type=submit]"
  const submit = () => click(primary)
  const poll = () => act(async () => { for (const fn of [...timers]) { timers.delete(fn); fn() } })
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
  view.strategy.canTalk=true
  view.undo="strategy"
  await submit()
  check("retry", "s3")
  const edit=".rs-talk-toggle"
  const ask=()=>click(".rs-director button[type=submit]")
  const message=()=>doc.querySelector<HTMLTextAreaElement>("textarea[name=comment]")!
  const before=calls.length
  assert.equal(doc.querySelector(edit)?.textContent,"სტრატეგიულ დირექტორთან საუბარი")
  assert.equal(doc.querySelector(edit)?.getAttribute("aria-expanded"),"false")
  assert.equal(doc.querySelector(primary)?.textContent,"ვეთანხმები სტრატეგიას")
  await click(edit)
  assert(doc.querySelector(".rs-director button[aria-label='ქართულად კარნახი']"))
  assert.equal(message().maxLength,3000)
  // JSDOM is installed after React DOM's legacy input-polyfill probe.
  let focused=false
  message().focus=()=>{focused=true}
  message().value="             "
  await ask()
  assert(focused)
  assert.match(doc.querySelector("[role=alert]")!.textContent,/შეტყობინება/)
  message().value="რატომ?"
  await click(edit)
  assert.equal(calls.length,before)
  await click(edit)
  assert.equal(message().value,"რატომ?")
  conflict=true
  await ask()
  assert.equal(check("talk","s4").get("comment"),"რატომ?")
  assert.equal(doc.querySelector(".rs-director + .rs-toolbar [role=alert]")!.textContent,"კვირა შეიცვალა.")
  assert.equal(message().value,"რატომ?")
  conflict=false
  await click(".rs-toolbar button")
  assert.equal(message().value,"რატომ?")

  // A short question elicits a response, with no new proposal or approval.
  view.strategy.conversation=[{id:"t1",question:"რატომ?",revision:1,status:"pending"}]
  view.token="s4-pending"
  await ask()
  assert.equal(check("talk","s4").get("comment"),"რატომ?")
  assert.match(doc.body.textContent,/პასუხს ამზადებს/)
  assert.equal(doc.querySelector("textarea[name=comment]"),null)
  assert.equal(doc.querySelector<HTMLButtonElement>(primary)?.disabled,true)
  assert.doesNotMatch(doc.body.textContent,/ერთი ნაბიჯით უკან/)
  assert.equal(timers.size,1)
  view.strategy.conversation[0]={...view.strategy.conversation[0]!,status:"done",decision:"answer",reply:"ჯერ გვერდზე ორ მაგალითს დავდებთ."}
  view.token="s4-answer"
  await poll()
  check("read")
  assert.equal(timers.size,0)
  assert.match(doc.body.textContent,/ჯერ გვერდზე ორ მაგალითს დავდებთ.*სტრატეგია უცვლელია/)
  assert.equal(message().value,"")
  assert.equal(doc.querySelector<HTMLButtonElement>(primary)?.disabled,false)
  assert.match(doc.body.textContent,/ერთი ნაბიჯით უკან/)

  // Failed attempts are retained for an editable retry, never auto-sent.
  const statement="სახელოსნო თებერვალში იხსნება."
  message().value=statement
  view.strategy.conversation.push({id:"t2",question:statement,revision:1,status:"failed"})
  view.token="s4-failed"
  await ask()
  assert.equal(check("talk","s4-answer").get("comment"),statement)
  assert.equal(timers.size,0)
  assert.match(doc.querySelector(".rs-director [role=alert]")!.textContent,/პასუხი ვერ მივიღეთ/)
  assert.equal(message().value,statement)
  view.strategy.conversation[1]={id:"t2",question:statement,revision:1,status:"pending"}
  view.token="s4-retry"
  await ask()
  assert.equal(check("talk","s4-failed").get("comment"),statement)
  view.strategy.conversation[1]={id:"t2",question:statement,revision:1,status:"done",decision:"revise",reply:"გახსნის თარიღი ცვლის ჩვენს გეგმას."}
  view.strategy={...view.strategy,revision:2,id:"revised",status:"queued",objective:"",canTalk:false,
    clarification:{statement,receivedAt:"2026-12-21T10:00:00Z",previous:{revision:1,objective:"ძველი მიზანი",rationale:""}}}
  view.token="s4-queued"
  await poll()
  check("read")
  assert.match(doc.body.textContent,/დაზუსტება მივიღეთ/)
  assert.match(doc.body.textContent,/ძველი მიზანი/)
  assert.match(doc.body.textContent,/გახსნის თარიღი ცვლის ჩვენს გეგმას/)
  assert.equal(doc.querySelector("button[type=submit]"),null)
  view.token="s4-review"
  view.strategy={...view.strategy,status:"proposed",objective:"ახალი მიზანი",canTalk:true,
    advice:{revisionSummary:"ახალი გარემოება.",spend:"საცდელი ხარჯი",reviewWhen:"მომავალ კვირას"}}
  await poll()
  check("read")
  assert.match(doc.body.textContent.replace(/\s+/g," "),/ახალი გარემოება.*ახალი მიზანი.*სახელოსნო თებერვალში იხსნება.*წინა შეთავაზება.*ძველი მიზანი/)
  assert.match(doc.querySelector(".rs-director details")!.textContent,/ჯერ გვერდზე ორ მაგალითს დავდებთ/)
  assert.equal(calls.filter(f=>f.get("action")==="studio.accept"||f.get("action")==="studio.revise").length,0)
  view.strategy.status = "approved"
  view.token = "s5"
  await submit()
  assert.equal(check("accept", "s4-review").has("comment"),false)
  // The approved strategy stays available for discussion. The week draft is independent.
  const priority=()=>doc.querySelector<HTMLTextAreaElement>("textarea[name=priority]")!
  priority().value = "შერჩევა"
  message().value = "თარიღი შეიცვალა."
  view.strategy.conversation!.push({id:"t3",question:"თარიღი შეიცვალა.",revision:2,status:"pending"})
  view.token="s5-pending"
  await ask()
  assert.equal(check("talk","s5").has("priority"),false)
  assert.equal(doc.querySelector<HTMLButtonElement>(primary)?.disabled,true)
  view.strategy.conversation![2]={id:"t3",question:"თარიღი შეიცვალა.",revision:2,status:"done",decision:"clarify",reply:"როდის იხსნება სახელოსნო?"}
  view.token="s5-clarify"
  await poll()
  assert.match(doc.body.textContent,/როდის იხსნება სახელოსნო.*საჭიროა დაზუსტება/)
  assert.equal(priority().value,"შერჩევა")
  delete view.undo
  view.plan = { id: "p", version: 1, status: "ready", objective: "კვირა", directions: ["ერთხელ"], error: null }
  view.token = "s6"
  await submit()
  assert.equal(check("week", "s5-clarify").get("priority"), "შერჩევა")
  conflict = true
  await submit()
  check("posts", "s6")
  assert(doc.querySelector<HTMLButtonElement>(primary)!.disabled)
  assert.equal(doc.querySelector("[role=alert]")!.textContent, "კვირა შეიცვალა.")
  conflict = false
  await click(".cab-tool")
  check("read")
  view.posts = { status: "running", progress:{phase:"outline", stage:"გუნდი ადგენს განრიგს",detail:"შერჩეულია იდეები."}, items: [], tasks: [], notes: [], error: null }
  await submit()
  check("posts", "s6")
  assert.match(doc.querySelector("[role=status]")!.textContent,/გუნდი ადგენს განრიგს.*შერჩეულია იდეები/)
  assert.equal(timers.size, 1)
  await toggle()
  assert.equal(timers.size, 0)
  view.posts = { status: "ready", items: [{ title: "სათაური", date: "2026-12-23", channel: "instagram", copy: "ასლი", visual: "ორიგინალი" }],
    tasks: ["გადაამოწმე"], notes: ["შენიშვნა"], error: null }
  await toggle()
  await settle()
  for (const word of ["სათაური", "ასლი", "ორიგინალი", "გადაამოწმე", "შენიშვნა"]) assert(doc.body.textContent.includes(word))
  assert.equal(doc.querySelector(primary), null)
  message().value="ბრენდის პირადი ჩანაწერი"
  hold = true
  await click(".cab-tool")
  hold = false
  view.posts = null
  view.strategy = null
  await render("b2", false)
  await settle()
  assert(inflight[0]?.aborted)
  await act(async () => { complete!() })
  assert(!doc.body.textContent.includes("სათაური"))
  assert(!doc.body.textContent.includes("სახელოსნო"))
  assert.equal(doc.querySelector(".rs-director"),null)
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
