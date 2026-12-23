import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { checkoutResponse, entry, go, validId } from "../src/app/offer/[code]/paths"
import { OfferDetails } from "../src/app/offer/[code]/view"
import { entryPaths, verificationReturn } from "../src/lib/auth/entry"
import type { OfferView } from "../src/lib/billing/offers"

const code = randomUUID()
const id = randomUUID()
const paymentId = randomUUID()
const path = "/offer/" + code
const receipt = "/payment/bog/" + paymentId
const origin = "https://app.unda.pro"
const start = new Date("2026-12-23T10:02:00.000Z")
const end = new Date("2027-01-23T10:02:00.000Z")

function render(status: OfferView["status"], change: Partial<OfferView> = {}, issue?: string) {
  const offer: OfferView = {
    id, code, plan: "solo", amount: 100, unit: "months", duration: 1, status, expiresAt: start,
    startsAt: null, endsAt: null, paymentId: null, ready: true, ...change,
  }
  return JSDOM.fragment(renderToStaticMarkup(createElement(OfferDetails, {
    offer, path, actor: "session-user", issue,
  })))
}

test("an invitation and bank return survive login, registration and verification", () => {
  assert.ok(validId(code))
  assert.ok(validId(paymentId))
  for (const bad of [code.replace(/-/g, ""), code + "/extra", "not-a-code", "../cabinet"]) {
    assert.equal(validId(bad), false)
  }
  for (const destination of [path, receipt]) for (const register of [true, false]) {
    const auth = new URL(entry(destination, register), origin)
    assert.equal(auth.pathname, register ? "/register" : "/login")
    const { next, newUserNext } = entryPaths(auth.searchParams.get("next"), true)
    assert.equal(next, destination)
    const confirmation = new URL(verificationReturn(newUserNext), origin)
    assert.equal(entryPaths(confirmation.searchParams.get("next"), true).next, destination)
  }
})

test("the normal login, invitation and receipt responses are same-origin redirects only", () => {
  const previous = process.env.BETTER_AUTH_URL
  try {
    process.env.BETTER_AUTH_URL = origin
    assert.equal(go(path).headers.get("Location"), origin + path)
    for (const next of [path, receipt]) {
      const result = checkoutResponse(next)
      assert.equal(result.status, 303)
      assert.equal(result.headers.get("Location"), origin + next)
    }
    assert.equal(go(entry(path)).headers.get("Location"), origin + entry(path))
    assert.throws(() => go("https://payment.bog.ge/?order_id=" + paymentId))
    assert.throws(() => go("//payment.bog.ge.example/"))
    assert.throws(() => go("https://user@payment.bog.ge/"))
    assert.throws(() => go("javascript:alert(1)"))
  } finally {
    if (previous === undefined) delete process.env.BETTER_AUTH_URL
    else process.env.BETTER_AUTH_URL = previous
  }
})

test("the bank handoff ends the POST locally, includes a safe fallback and hides the invitation URL", async () => {
  const destination = "https://payment.bog.ge/?order_id=" + paymentId + "&lang=ka&test='\"><script>alert(1)</script>"
  const bank = checkoutResponse(destination)
  assert.equal(bank.status, 200)
  assert.equal(bank.headers.get("Location"), null)
  assert.match(bank.headers.get("Content-Type")!, /text\/html/)
  assert.equal(bank.headers.get("Referrer-Policy"), "no-referrer")
  assert.match(bank.headers.get("Cache-Control")!, /no-store/)
  assert.match(bank.headers.get("Content-Security-Policy")!, /default-src 'none'/)
  const html = await bank.text()
  assert.ok(!html.includes(code))
  assert.match(html, /&amp;lang=ka&amp;test=/)
  const doc = new JSDOM(html).window.document
  const link = doc.querySelector("a")!
  assert.equal(doc.querySelectorAll("script, form, img, iframe, [onclick]").length, 0)
  assert.equal(doc.querySelectorAll("a").length, 1)
  assert.equal(link.textContent, "გადადი საქართველოს ბანკში")
  assert.equal(link.rel, "noreferrer")
  assert.equal(link.href, new URL(destination).href)
  assert.equal(doc.querySelector('meta[http-equiv="refresh"]')?.getAttribute("content"), "0;url=" + link.href)
})

test("invalid checkouts cannot become arbitrary documents or redirects", () => {
  for (const url of [
    "/cabinet", "/offer/bad", path + "?next=https://example.org", "//payment.bog.ge/",
    "javascript:alert(1)", "data:text/plain,checkout", "http://payment.bog.ge/?order_id=" + id,
    "https://payment.bog.ge.example/?order_id=" + id, "https://user@payment.bog.ge/?order_id=" + id,
    "https://payment.bog.ge/", "https://payment.bog.ge/?order_id=invalid",
    "https://payment.bog.ge/?order_id=" + id + "&order_id=" + id,
  ]) assert.throws(() => checkoutResponse(url))
})

test("only an explicit claim POST is available until the administrator approves", () => {
  const view = render("open")
  const form = view.querySelector("form")!
  assert.equal(form.getAttribute("action"), path + "/action")
  assert.equal(form.method, "post")
  assert.deepEqual([...form.querySelectorAll("input")].map(i => [i.name, i.value]), [
    ["actor", "session-user"], ["action", "claim"],
  ])
  assert.match(view.textContent!, /14:02/)
  assert.doesNotMatch(view.textContent!, /გადაიხადე/)
  for (const status of ["claimed", "rejected", "revoked", "expired", "review", "refunded", "refund_pending", "ended"] as const) {
    assert.equal(render(status).querySelector("form"), null, status)
  }
})

test("approved one-time charge uses the total price, never the public monthly rate", () => {
  const approved = render("approved")
  assert.equal(approved.querySelector("button")?.textContent, "გადაიხადე 1 ₾")
  assert.equal(approved.querySelector('input[name="action"]')?.getAttribute("value"), "pay")
  assert.match(approved.textContent!, /ავტომატურად არ განახლდება/)
  assert.doesNotMatch(approved.textContent!, /249|Flitt|სატესტო/)
  assert.equal(approved.querySelector('input[name="amount"], input[name="plan"], input[type="checkbox"]'), null)
  const custom = render("approved", { amount: 15000, duration: 3, plan: "studio" }, "retry")
  assert.match(custom.textContent!, /გადახდა არ დასრულებულა/)
  assert.match(custom.textContent!, /150 ₾/)
  assert.match(custom.textContent!, /3 თვე/)
  assert.match(custom.textContent!, /Manager/)
  assert.equal(render("approved", { ready: false }).querySelector("form"), null)
  assert.equal(render("approved", { amount: 0 }).querySelector("form"), null)
})

test("pending orders offer a receipt check, with resume limited to eligible checkouts", () => {
  for (const ready of [true, false]) {
    const pending = render("processing", { ready, paymentId })
    assert.ok(pending.querySelector('a[href="' + receipt + '"]'))
    assert.equal(!!pending.querySelector("form"), ready)
    assert.doesNotMatch(pending.textContent!, /გადახდა დადასტურებულია/)
  }
})

test("active and free offers lead to the cabinet and show exact service dates without a charge button", () => {
  for (const amount of [100, 0]) {
    const view = render("active", { startsAt: start, endsAt: end, amount })
    assert.ok(view.querySelector('a[href="/cabinet"]'))
    assert.equal(view.querySelector("form"), null)
    assert.deepEqual([...view.querySelectorAll("time")].map(t => t.dateTime), [start.toISOString(), end.toISOString()])
    assert.match(view.textContent!, amount ? /გადახდა დადასტურებულია/ : /უფასოდ გააქტიურდა/)
  }
})
