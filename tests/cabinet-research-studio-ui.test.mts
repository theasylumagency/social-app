import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import { weekDecisionFixture } from "./week-editorial-fixture"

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
  view.strategy.status = "approved"
  view.token = "s5"
  await submit()
  check("accept", "s4")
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
  assert.equal(doc.querySelector(".wk-editorial"), null)
  view.posts = { status: "ready", items: [], tasks: [], notes: [], error: null, editorial: weekDecisionFixture() }
  await click(".cab-tool")
  const summary = doc.querySelector(".wk-editorial")!.textContent
  for (const word of ["სახელოსნოს მფლობელი","რატომ გადავდეთ შეთავაზება","რატომ გადავდეთ რეკლამა","გახსნისას შევაფასებთ."])
    assert(summary.includes(word))
  assert.equal(doc.querySelector(".rs-check"), null)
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
