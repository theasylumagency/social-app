import assert from "node:assert/strict"
import test from "node:test"
import { JSDOM } from "jsdom"
import { act, createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { BuyCredits, RefillSettings, type Options } from "../src/app/cabinet/credit-controls"
import { CREDIT_LIMIT, CREDIT_UNIT_TETRI } from "../src/lib/billing/credit-queue"
import { refillTerms } from "../src/lib/billing/credit-payments"

const common = { unit: CREDIT_UNIT_TETRI, max: CREDIT_LIMIT, canSave: true }
const requestId = "11111111-1111-4111-8111-111111111111"
const settings: Options = { enabled: false, threshold: 10, quantity: 20, limit: 800, spent: 0, pending: 0 }
function refill(overrides: Partial<ComponentProps<typeof RefillSettings>> = {}) {
  return createElement(RefillSettings, { ...common, settings, remaining: 11, hasCard: true, ...overrides })
}

test("manual purchases use the sandbox, a stable request ID and a separately optional card consent", () => {
  assert.equal(CREDIT_UNIT_TETRI, 20)
  const view = JSDOM.fragment(renderToStaticMarkup(createElement(BuyCredits, { ...common, requestId })))
  const form = view.querySelector("form")!
  assert.equal(form.getAttribute("action"), "/sandbox/manage?section=credits")
  assert.equal(form.method, "post")
  assert.equal(form.querySelector<HTMLInputElement>('[name="requestId"]')!.value, requestId)
  assert.equal(form.querySelector<HTMLInputElement>('[name="action"]')!.value, "buy")
  assert.equal(form.querySelector<HTMLInputElement>('[name="amount"]')!.value, "400")
  assert.match(form.textContent, /4\.00 ₾/)
  assert.equal(form.querySelector<HTMLInputElement>('[name="save"]')!.checked, false)
  assert.equal(form.querySelector('[name="enabled"],[name="renew"]'), null)
  assert.match(form.textContent, /30-დღიანი/)
  const noRebill = JSDOM.fragment(renderToStaticMarkup(createElement(BuyCredits, { ...common, requestId, canSave: false })))
  assert.equal(noRebill.querySelector('[name="save"]'), null)
})

test("refill availability, spent and reserved budget, and threshold warnings use committed balances", () => {
  for (const props of [{ hasCard: false }, { canSave: false }]) {
    const view = JSDOM.fragment(renderToStaticMarkup(refill(props)))
    assert.equal(view.querySelector('[name="enabled"]'), null)
    assert.equal(view.querySelector("button")!.disabled, false, "terms can be saved without activation")
  }
  const limited = JSDOM.fragment(renderToStaticMarkup(refill({
    remaining: 10, settings: { ...settings, enabled: true, spent: 200, pending: 200 },
  })))
  assert.match(limited.textContent!, /კიდევ 1 შევსება/)
  assert.match(limited.textContent!, /უკვე ზღვარზეა/)
  assert.equal(limited.querySelector<HTMLInputElement>('[name="enabled"]')!.checked, true)
  assert.equal(limited.querySelector('[name="renew"],[name="save"]'), null)
  const exhausted = JSDOM.fragment(renderToStaticMarkup(refill({ settings: { ...settings, spent: 400, pending: 400 } })))
  assert.match(exhausted.textContent!, /კიდევ 0 შევსება/)
})

test("editing quantities and thresholds recalculates quotes, validates forms and does not link consents", async t => {
  const dom = new JSDOM("<!doctype html><div id='app'></div>", { url: "https://example.test" })
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true }
  const prior = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => {
    dom.window.close()
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  // React DOM detects native input support when it is first imported.
  const { createRoot } = await import("react-dom/client")
  const host = dom.window.document.getElementById("app")!
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement("div", null, createElement(BuyCredits, { ...common, requestId }), refill())))
    const [buy, auto] = Array.from(host.querySelectorAll("form"))
    assert.ok(buy && auto)
    const input = (form: HTMLFormElement, name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!
    const change = async (form: HTMLFormElement, name: string, value: string) => {
      const el = input(form, name)
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(el, value)
        el.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
      })
    }
    const terms = () => {
      const values = new FormData()
      new dom.window.FormData(auto).forEach((v, k) => values.append(k, String(v)))
      return refillTerms(values)
    }
    assert.deepEqual(terms(), { threshold: 10, quantity: 20, limit: 800, enabled: false })
    assert.match(auto.textContent, /10-მდე/)
    assert.match(auto.textContent, /კიდევ 2 შევსება/)
    await act(async () => input(buy, "save").click())
    assert.equal(terms()?.enabled, false)
    await act(async () => input(auto, "enabled").click())
    assert.equal(terms()?.enabled, true)
    await act(async () => input(buy, "save").click())
    assert.equal(terms()?.enabled, true)
    await change(buy, "quantity", "1")
    assert.equal(input(buy, "amount").value, "20")
    assert.match(buy.textContent, /0\.20 ₾/)
    await change(buy, "quantity", "10")
    assert.equal(input(buy, "amount").value, "200")
    assert.match(buy.textContent, /2\.00 ₾/)
    assert.match(auto.textContent, /4\.00 ₾/)
    for (const invalid of ["", "0", "-1", "1.5", String(CREDIT_LIMIT + 1)]) {
      await change(buy, "quantity", invalid)
      assert.equal(buy.querySelector("button")!.disabled, true)
      assert.equal(input(buy, "amount").value, "0")
    }
    await change(auto, "threshold", "0")
    assert.equal(terms()?.threshold, 0)
    assert.match(auto.textContent, /ბალანსი 0-მდე/)
    for (const [key, invalid, valid] of [
      ["threshold", "-1", "10"], ["threshold", "1.5", "0"], ["quantity", "0", "20"],
      ["limit", "3.99", "4,00"], ["limit", "8.001", "8.00"], ["limit", "", "8"],
    ] as const) {
      await change(auto, key, invalid)
      assert.equal(auto.querySelector("button")!.disabled, true)
      assert.ok(auto.querySelector('[role="alert"]'))
      assert.equal(terms(), null)
      await change(auto, key, valid)
      assert.equal(auto.querySelector("button")!.disabled, false)
      assert.ok(terms())
    }
    await change(auto, "quantity", "10")
    assert.match(auto.textContent, /2\.00 ₾/)
    assert.match(auto.textContent, /კიდევ 4 შევსება/)
    assert.deepEqual(terms(), { threshold: 0, quantity: 10, limit: 800, enabled: true })
    await act(async () => input(auto, "enabled").click())
    assert.equal(terms()?.enabled, false)
    assert.equal(input(buy, "save").checked, false)
  } finally {
    await act(async () => root.unmount())
  }
})

test("live credit forms disclose one payment, bind the actor and never request a card token", () => {
  const form = JSDOM.fragment(renderToStaticMarkup(createElement(BuyCredits, {
    ...common, requestId, liveActor: "buyer",
  }))).querySelector("form")!
  assert.equal(form.method, "post")
  assert.equal(form.querySelector<HTMLInputElement>('[name="mode"]')!.value, "live")
  assert.equal(form.querySelector<HTMLInputElement>('[name="actor"]')!.value, "buyer")
  assert.equal(form.querySelector<HTMLInputElement>('[name="amount"]')!.value, "400")
  assert.equal(form.querySelector('[name="save"],[name="renew"],[name="enabled"]'), null)
  assert.match(form.textContent, /4\.00 ₾/)
  assert.match(form.textContent, /ერთჯერადია/)
  assert.doesNotMatch(form.textContent, /სატესტო|Flitt/)
})
