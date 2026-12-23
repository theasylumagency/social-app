import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { JSDOM } from "jsdom"
import { parseOfferForm, toTetri } from "../src/app/admin/offer-input"
import { OffersView } from "../src/app/admin/offers"
import type { AdminOffer } from "../src/lib/billing/offers"

const id = randomUUID()
const code = randomUUID()

test("the invitation price converts decimal GEL exactly and never defaults to a free grant", () => {
  for (const [raw, amount] of [["0", 0], ["0,01", 1], ["1.15", 115], [" 150 ", 15000], ["100000.00", 10000000]] as const) {
    assert.equal(toTetri(raw), amount)
  }
  for (const raw of ["", " ", "-1", "+3", "1.001", "100000.01", "1e3", "12,3.4", "7 ₾", "abc", "1."]) {
    assert.equal(toTetri(raw), null, raw)
  }
})

test("only supported plans and bounded terms reach the service", () => {
  const base = { action: "create", plan: "solo", price: "1", unit: "months", duration: "1", expiryDays: "7" }
  const parse = (fields: Record<string, string>) => parseOfferForm(new URLSearchParams({ ...base, ...fields }))
  assert.deepEqual(parse({ email: " Ann@Example.org ", note: "  Partner  " }), { action: "create",
    input: { plan: "solo", amount: 100, unit: "months", duration: 1, expiryDays: 7, email: "ann@example.org", note: "Partner" } })
  assert.deepEqual(parse({ plan: "agency", price: "0", unit: "days", duration: "365", expiryDays: "90" }),
    { action: "create", input: { plan: "agency", amount: 0, unit: "days", duration: 365, expiryDays: 90 } })
  for (const fields of [{ plan: "custom" }, { plan: "__proto__" }, { price: "" }, { duration: "13" }, { duration: "0" },
    { duration: "1.1" }, { duration: "366", unit: "days" }, { unit: "weeks" }, { expiryDays: "91" },
    { email: "a@a@b.org" }, { note: "a".repeat(501) }]) assert.equal(parse(fields), null)
  const duplicate = new URLSearchParams(base)
  duplicate.append("price", "0")
  assert.equal(parseOfferForm(duplicate), null)
})

test("approvals and refunds require confirmation tied to the exact offer", () => {
  for (const action of ["approve", "refund", "retryRefund"]) {
    assert.equal(parseOfferForm(new URLSearchParams({ action, id })), null)
    assert.equal(parseOfferForm(new URLSearchParams({ action, id, confirm: randomUUID() })), null)
    assert.deepEqual(parseOfferForm(new URLSearchParams({ action, id, confirm: id })), { action, id })
  }
  assert.equal(parseOfferForm(new URLSearchParams({ action: "refresh", id: "bad" })), null)
  assert.equal(parseOfferForm(new URLSearchParams({ action: "pay", id })), null)
})

function page(status: AdminOffer["status"], amount = 100, canRetryRefund = false) {
  const offer: AdminOffer = {
    id, code, amount, status, canRetryRefund, plan: "solo", duration: 1, unit: "months", expiresAt: new Date(), createdAt: new Date(),
    startsAt: null, endsAt: null, email: "invited@example.org", note: "Private <script>text</script>",
    customerName: status === "open" ? null : "Ann", customerEmail: status === "open" ? null : "ann@example.org",
  }
  const app = createElement(OffersView, { offers: [offer], show: "", email: "", issue: "", saved: "" })
  return JSDOM.fragment(renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: { refresh() {} } as never }, app)))
}

test("the admin can copy an invitation, verify the claimant, and act only on the applicable state", () => {
  const open = page("open")
  const link = open.querySelector<HTMLInputElement>(".adm-offer-copy input")!.value
  assert.equal(new URL(link).pathname, "/offer/" + code)
  assert.ok(!link.includes(id))
  assert.equal(open.querySelector("script"), null)
  const claimed = page("claimed")
  assert.match(claimed.textContent ?? "", /ann@example.org/)
  assert.ok(claimed.querySelector('button[value="approve"]')?.closest("form")?.querySelector('input[name="confirm"][required]'))
  assert.ok(claimed.querySelector('button[value="reject"]'))
  assert.ok(claimed.querySelector('button[value="revoke"]'))
  assert.equal(claimed.querySelector(".adm-offer-copy"), null)
  for (const state of ["active", "ended"] as const) {
    assert.ok(page(state).querySelector('button[value="refund"]')?.closest("form")?.querySelector('input[name="confirm"][required]'))
    assert.equal(page(state, 0).querySelector('button[value="refund"]'), null)
  }
  for (const state of ["review", "processing", "refund_pending"] as const) {
    const row = page(state).querySelector(".adm-offer-list")!
    assert.deepEqual(Array.from(row.querySelectorAll("button"), button => button.value), ["refresh"])
  }
  const retry = page("refund_pending", 100, true).querySelector('button[value="retryRefund"]')
  assert.ok(retry?.closest("form")?.querySelector('input[name="confirm"][required]'))
  for (const state of ["expired", "revoked", "rejected", "refunded"] as const) {
    assert.equal(page(state).querySelector(".adm-offer-list button"), null)
  }
})
