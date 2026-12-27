import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { JSDOM } from "jsdom"
import { WeeklyCadenceClient } from "../src/app/workspace/weekly-cadence-client"
import type { PostCadence, PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import { scheduleFixture } from "./weekly-posts-fixture"

test("weekly counts allow 0 and 100+, preserve untouched channels and prevent invalid or blocked saves", async t => {
  const { window } = new JSDOM("<div id='root'></div>", { url: "https://app.unda.pro/workspace/week" })
  const doc = window.document
  const globals = { window, document: doc, navigator: window.navigator, self: window, IS_REACT_ACT_ENVIRONMENT: true }
  const originals = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import("react-dom/client")
  const root = createRoot(doc.getElementById("root")!)
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const batch: PostsBatch = {
    runId: "week", status: "ready", step: "ready", error: null, approvedAt: null, leaseUntil: null, updatedAt: "",
    payload: { outline: scheduleFixture(), copies: {}, repairs: 0, review: null, cadence: { facebook: 3, instagram: 2 } },
  }
  const saves: PostCadence[] = []
  const render = (blocked = false, busy = false) => act(async () => root.render(createElement(WeeklyCadenceClient, {
    batch, week: "2026-12-14", busy, blocked, onSave: async value => { saves.push(value) },
    onStart: () => assert.fail(), onRetry: () => assert.fail(),
  })))
  await render()
  const fields = [...doc.querySelectorAll<HTMLInputElement>(".wp-cadence-channels input")]
  assert.deepEqual(fields.map(field => field.value), ["3", "2", "0"])
  assert.ok(fields.every(field => field.type === "number" && !field.hasAttribute("max") && field.min === "0" && field.step === "1"))
  const input = (i: number, value: string) => act(async () => {
    const field = fields[i]!
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(field, value)
    field.dispatchEvent(new window.Event("input", { bubbles: true }))
  })
  const save = () => doc.querySelector<HTMLButtonElement>(".wp-cadence-save .wp-button")!
  const submit = () => act(async () => {
    doc.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))
  })
  for (const value of ["", "-1", "1.5", "1e3", "9007199254740992"]) {
    await input(0, value)
    assert.equal(fields[0]!.value, value)
    assert.equal(save().disabled, true)
    await submit()
  }
  await input(0, "")
  await input(0, "100")
  assert.equal(save().disabled, false)
  await render(true)
  assert.ok(fields.every(field => field.disabled))
  await submit()
  await render(false, true)
  assert.equal(save().disabled, true)
  await submit()
  assert.deepEqual(saves, [])
  await render()
  await act(async () => save().click())
  assert.deepEqual(saves, [{ facebook: 100, instagram: 2 }])
  await input(0, "0")
  await input(2, "123")
  await act(async () => save().click())
  assert.deepEqual(saves.at(-1), { facebook: 0, instagram: 2, linkedin: 123 })
  await act(async () => doc.querySelector<HTMLButtonElement>(".wp-cadence-save .wp-text-link")!.click())
  assert.deepEqual(fields.map(field => field.value), ["3", "2", "0"])
  assert.equal(save(), null)
})
