import assert from "node:assert/strict"
import test from "node:test"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { Subscription } from "../src/app/cabinet/subscription"
import { entryPaths, verificationReturn } from "../src/lib/auth/entry"
import type { Membership } from "../src/lib/billing/orders"

const plans = "/cabinet?tab=subscription"
function mailReturn(next: string) {
  const link = new URL(verificationReturn(next), "https://app.unda.pro")
  assert.equal(link.pathname, "/login")
  assert.equal(link.searchParams.get("verified"), "1")
  return entryPaths(link.searchParams.get("next"), true).next
}
test("direct first-time registration opens research, existing logins keep their destination", () => {
  for (const value of [undefined, "/", "/cabinet", "/cabinet?tab=overview"]) {
    const { next, newUserNext } = entryPaths(value, true)
    assert.equal(next, value ?? "/")
    assert.equal(newUserNext, "/research")
    assert.equal(mailReturn(newUserNext), "/research")
  }
  for (const bad of ["//example.org", "/.//example.org", "/api/auth/sign-out", ["/account"]]) {
    assert.deepEqual(entryPaths(bad, true), { next: "/", newUserNext: "/research" })
  }
  for (const next of ["/account", "/cabinet?tab=connections#website", "/accounting", "/sandbox?result=1"]) {
    assert.deepEqual(entryPaths(next, true), { next, newUserNext: next })
  }
  assert.deepEqual(entryPaths(undefined, false), { next: "/", newUserNext: "/" })
})

test("free entry retains only the optional domain and anonymous referral marker", () => {
  const cases = [
    ["/research", "/research"],
    ["/research?website=", "/research"],
    ["/research?via=friend", "/research?via=friend"],
    ["/research?website=https%3A%2F%2Fexample.org%2Fshop%3Ftoken%3Dsecret&via=friend&extra=test", "/research?website=example.org&via=friend"],
    ["/research?website=me%40example.org&via=not-friend", "/research"],
  ] as const
  for (const [input, output] of cases) {
    assert.deepEqual(entryPaths(input, true), { next: output, newUserNext: output })
    assert.equal(mailReturn(output), output)
  }
})

test("all six paid choices stay selected after signup, on email verification and after sign in", () => {
  for (const plan of ["solo","studio","agency"]) for (const period of ["month","year"]) {
    const query = "?plan="+plan+"&period="+period
    const checkout = "/sandbox"+query
    for (const path of ["/cabinet", "/sandbox", "/sandbox/start"]) {
      assert.deepEqual(entryPaths(path + query, true), { next: checkout, newUserNext: checkout })
    }
    assert.equal(mailReturn(checkout), checkout)
  }
  for (const query of ["?plan=solo","?plan=constructor&period=month","?plan=solo&period=other","?plan=agency&plan=solo&period=year"]) {
    assert.deepEqual(entryPaths("/sandbox"+query, true), { next: plans, newUserNext: plans })
  }
})

function render(overrides: Partial<ComponentProps<typeof Subscription>>) {
  return JSDOM.fragment(renderToStaticMarkup(createElement(Subscription, {
    readAt: Date.now(), current: null, pending: null, last: null, first: null, count: 0,
    hasStudy: false, canStartStudy: true, pick: null, query: {}, ...overrides,
  })))
}
test("Free is a full card with no order or card entry, and paid choices stay on their exact period", () => {
  for (const period of ["month","year"]) {
    const view = render({query:{period}})
    const cards = Array.from(view.querySelectorAll(".plan-options article"))
    assert.deepEqual(cards.map(c=>c.getAttribute("data-plan")), ["free","solo","studio","agency"])
    assert.deepEqual(cards.map(c=>c.querySelector("a")?.getAttribute("href")), [
      "/research", ...["solo","studio","agency"].map(plan=>"/sandbox?plan="+plan+"&period="+period)
    ])
    assert.match(cards[0]!.textContent!, /დაიწყე უფასოდ/)
    assert.match(cards[0]!.textContent!, /0 ₾/)
    assert.equal(cards[0]!.querySelector("form,input"), null)
    assert.doesNotMatch(view.textContent!, /გაუქმება და თანხის დაბრუნება/)
  }
})

test("an existing study reopens, and paid, expired or pending accounts cannot start a fresh study here", () => {
  const prior = render({ hasStudy:true, canStartStudy:false, count:1 })
  assert.match(prior.querySelector("[data-plan=free]")!.textContent!, /ჩემი კვლევა/)
  assert.doesNotMatch(prior.textContent!, /დაიწყე უფასოდ/)
  const order = { plan:"solo", period:"month", access_plan:"solo", access_period:"month",
    cycle_start: new Date(Date.now()-86400000), cycle_end: new Date(Date.now()+86400000), amount:24900 } as Membership
  for (const data of [{current:order}, {current:order,hasStudy:true}, {first:order}, {pending:order}, {canStartStudy:false}]) {
    const screen = render(data)
    assert.equal(screen.querySelector("[data-plan=free]"), null)
    assert.equal(screen.querySelectorAll(".plan-options article").length, 3)
  }
})
