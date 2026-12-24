import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { BetaLanding } from "../src/app/beta-landing"
import { AuthForm } from "../src/app/(auth)/auth-form"

function login(closedBeta: boolean, initialError = "") {
  const form = createElement(AuthForm, { mode: "login", google: true, closedBeta, initialError })
  const tree = createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, form)
  return JSDOM.fragment(renderToStaticMarkup(tree))
}

test("public beta homepage announces the opening and offers a single member entry", () => {
  const page = JSDOM.fragment(renderToStaticMarkup(createElement(BetaLanding)))
  assert.equal(page.querySelector("time")?.dateTime, "2027-01-15")
  assert.match(page.querySelector("h1")!.textContent, /15 იანვარს/)
  assert.equal(page.querySelector('header a[href="/login"]')?.textContent, "შესვლა")
  assert.equal(page.querySelectorAll('a[href^="/"]').length, 1)
  assert.equal(page.querySelector('form, a[href*="register"], a[href*="cabinet"]'), null)
})

test("closed beta keeps Google, password and recovery, without advertising signup", () => {
  const page = login(true)
  assert.match(page.querySelector(".auth-intro")!.textContent, /მოწვეულ/)
  assert.match(page.querySelector(".auth-provider")!.textContent, /Google/)
  assert.ok(page.querySelector('input[autocomplete="current-password"]'))
  assert.ok(page.querySelector('a[href^="/forgot-password"]'))
  assert.equal(page.querySelector('a[href="/beta/login"]')?.textContent, "Meta reviewer sign in")
  assert.equal(page.querySelector('a[href*="/register"]'), null)
})

test("beta denies sign-in without telling visitors whether a particular account exists", () => {
  const denied = ["signup_disabled", "INVALID_EMAIL_OR_PASSWORD", "BETA_CLOSED"].map(code =>
    login(true, code).querySelector('[role="alert"]')?.textContent)
  assert.equal(new Set(denied).size, 1)
  assert.match(denied[0]!, /მოწვევასთან/)
})

test("regular login keeps the registration path and has no beta copy or review link", () => {
  const page = login(false)
  assert.ok(page.querySelector('a[href^="/register?next="]'))
  assert.equal(page.querySelector('a[href^="/beta/"]'), null)
  assert.doesNotMatch(page.textContent!, /მოწვეულ|15 იანვარს/)
})
