import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { CookieJar, JSDOM, VirtualConsole } from "jsdom"

const source = readFileSync(new URL("../public/unda-analytics.js", import.meta.url), "utf8")
const homepage = "https://unda.pro/"
const cabinet = "https://app.unda.pro/cabinet"
const ga = "G-W0BNR107W7"
const pixel = "1146997304874892"
const clarity = "zwx5vmbr80"
const gtm = "GTM-P4KH2LQM"

// Do not fetch or execute remote tags. Only the first-party script runs.
async function page(t, { url = homepage, choice, receipts = [], cookieJar = new CookieJar() } = {}) {
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on("jsdomError", error => errors.push(error.message))
  const { window } = new JSDOM("<!doctype html><html><head><script></script></head><body></body></html>", {
    url, cookieJar, virtualConsole, runScripts: "outside-only", pretendToBeVisual: true
  })
  t.after(() => {
    window.close()
    assert.deepEqual(errors, [])
  })
  if (choice !== undefined) {
    window.document.cookie = "unda_choice_v1=" + choice + "; Domain=unda.pro; Path=/; Secure; SameSite=Lax"
  }
  for (const cookie of receipts) window.document.cookie = cookie + "; Path=/; Secure; SameSite=Lax"
  window.eval(source)
  await new Promise(resolve => window.addEventListener("load", resolve, { once: true }))
  return window
}

const scripts = w => Array.from(w.document.querySelectorAll("script[src]"), s => new URL(s.src))
const emit = (w, type, detail) => w.dispatchEvent(new w.CustomEvent("unda:" + type, { detail }))
function triggerTags(w) {
  for (const id of [ga, pixel, clarity]) emit(w, "tag", id)
}
const events = (w, name) => Array.from(w.dataLayer || []).filter(row => row[0] === "event" && row[1] === name)
const outbound = w => JSON.stringify([w.dataLayer, w.fbq?.queue, w.clarity?.q, scripts(w)])

function expectVendors(w, { analytics, ads, replay }) {
  const loaded = scripts(w)
  const count = (host, path, id) => loaded.filter(s =>
    s.origin === "https://" + host && s.pathname === path && (!id || s.searchParams.get("id") === id)
  ).length
  assert.equal(count("www.googletagmanager.com", "/gtm.js", gtm), Number(analytics || ads))
  assert.equal(count("www.googletagmanager.com", "/gtag/js", ga), 0)
  const layer=Array.from(w.dataLayer||[])
  assert.equal(layer.filter(e=>e.event==="unda_ga_init").length,Number(analytics))
  assert.equal(layer.filter(e=>e[0]==="config").length,0)
  if(analytics) {
    const init = layer.findIndex(e=>e.event==="unda_ga_init")
    const defaults = layer.findIndex(e=>e[0]==="set" && e[1].send_page_view===false)
    assert.ok(defaults>0 && defaults<init && init<layer.findIndex(e=>e[0]==="event" && e[1]==="page_view"))
  }
  assert.equal(count("connect.facebook.net", "/en_US/fbevents.js"), Number(ads))
  assert.equal(count("www.clarity.ms", "/tag/" + clarity), Number(replay))
  assert.equal(events(w, "page_view").length, Number(analytics))
}

test("no choice, refusal and malformed consent block even direct tag callbacks", async t => {
  for (const choice of [undefined, "00", "111", "invalid"]) {
    const w = await page(t, { choice })
    triggerTags(w)
    emit(w, "measure", { name: "select_plan", plan: "solo" })
    assert.deepEqual(scripts(w), [])
    assert.equal(events(w, "page_view").length, 0)
    assert.equal(events(w, "select_plan").length, 0)
  }
})

for (const choice of ["10", "01", "11"]) {
  test("GTM callbacks respect consent " + choice + " and cannot double-count a page", async t => {
    const w = await page(t, { choice })
    assert.equal(scripts(w).length, 1)
    assert.equal(scripts(w)[0].searchParams.get("id"), gtm)
    triggerTags(w)
    triggerTags(w)
    const analytics = choice[0] === "1"
    expectVendors(w, { analytics, ads: choice[1] === "1", replay: analytics })
    const consent = w.dataLayer[0]
    assert.equal(consent[0], "consent")
    assert.equal(consent[1], "default")
    for (const key of ["analytics_storage", "ad_storage", "ad_user_data", "ad_personalization"]) {
      assert.equal(consent[2][key], "denied")
    }
  })
}

test("a parent-domain choice reaches the cabinet without starting session recording", async t => {
  const cookieJar = new CookieJar()
  await page(t, { choice: "11", cookieJar })
  const w = await page(t, { url: cabinet, cookieJar })
  triggerTags(w)
  expectVendors(w, { analytics: true, ads: true, replay: false })
})

test("only recognized event names and approved plan data reach vendors", async t => {
  const w = await page(t, { url: cabinet, choice: "11" })
  triggerTags(w)
  emit(w, "measure", { name: "select_plan", plan: "solo" })
  assert.equal(events(w, "select_plan").length, 1)
  assert.match(JSON.stringify(events(w, "select_plan")), /"solo"/)
  emit(w, "measure", { name: "unknown_event", email: "private@example.org" })
  emit(w, "measure", { name: "select_plan", plan: "private@example.org" })
  emit(w, "measure", { name: "registration_start", email: "private@example.org", note: "confidential" })
  assert.doesNotMatch(outbound(w), /unknown_event|private|confidential/)
})

test("public plan links measure one selection for cabinet and legacy URLs, never billing details", async t => {
  const w=await page(t,{url:"https://unda.pro/social/",choice:"10"})
  triggerTags(w)
  const a=w.document.createElement("a")
  w.document.body.append(a)
  a.addEventListener("click",e=>e.preventDefault())
  for(const url of [
    "https://app.unda.pro/cabinet?tab=subscription&plan=studio&period=year&extra=4&amount=123456",
    "https://app.unda.pro/sandbox/start?plan=solo&period=month",
    "https://app.unda.pro/login?next="+encodeURIComponent("/cabinet?tab=subscription&plan=solo&period=year&extra=1"),
    "https://app.unda.pro/login?next="+encodeURIComponent("https://other.example/cabinet?tab=subscription&plan=agency"),
    "https://app.unda.pro/cabinet?tab=subscription",
    "https://app.unda.pro/cabinet?tab=brand&plan=agency",
    "https://other.example/cabinet?tab=subscription&plan=agency"
  ]){
    a.href=url
    a.click()
  }
  const selected=JSON.stringify(events(w,"select_plan"))
  assert.equal(events(w,"select_plan").length,3)
  assert.match(selected,/studio/)
  assert.match(selected,/solo/)
  assert.doesNotMatch(selected,/agency|period|extra|123456|amount|sandbox|cabinet/)
})

test("password reset pages cannot initialize tags or forward the token", async t => {
  const w = await page(t, { url: "https://app.unda.pro/reset-password?token=secret", choice: "11" })
  triggerTags(w)
  assert.deepEqual(scripts(w), [])
  assert.doesNotMatch(outbound(w), /secret|reset-password/)
  assert.equal(events(w, "page_view").length, 0)
})

test("signup and email verification receipts are consumed once across cabinet reloads", async t => {
  const cookieJar = new CookieJar()
  const receipts = ["unda_pending_signup=sign_up", "unda_pending_verified=email_verified"]
  const w = await page(t, { url: cabinet, choice: "10", receipts, cookieJar })
  triggerTags(w)
  triggerTags(w)
  assert.doesNotMatch(w.document.cookie, /unda_pending_(signup|verified)=/)
  const next = await page(t, { url: cabinet, cookieJar })
  triggerTags(next)
  for (const name of ["sign_up", "email_verified"]) {
    assert.equal(events(w, name).length, 1, name)
    assert.equal(events(next, name).length, 0, name)
  }
  assert.equal(events(next, "page_view").length, 1)
})

test("the actual control respects a separate marketing refusal and propagates it across domains", async t => {
  const cookieJar = new CookieJar()
  const w = await page(t, { cookieJar })
  const root=w.document.getElementById("unda-choices").shadowRoot
  root.getElementById("more").click()
  root.getElementById("stats").click()
  root.getElementById("save").click()
  triggerTags(w)
  expectVendors(w,{analytics:true,ads:false,replay:true})
  const app=await page(t,{url:cabinet,cookieJar})
  triggerTags(app)
  expectVendors(app,{analytics:true,ads:false,replay:false})
})

test("private search values, authentication and test checkouts are never sent", async t => {
  const w=await page(t,{url:cabinet+"?website=client.example&tab=brand",choice:"11"})
  triggerTags(w)
  expectVendors(w,{analytics:true,ads:false,replay:false})
  assert.doesNotMatch(outbound(w),/client\.example/)
  for(const path of ["/payment/success","/login?token=private","/api/auth/callback/google","/sandbox?result=1"]){
    const c=await page(t,{url:"https://app.unda.pro"+path,choice:"11"})
    triggerTags(c)
    assert.equal(scripts(c).length,0)
  }
})

test("first-party page view on an actual route change and no duplication after hydration",async t=>{
  const w=await page(t,{url:cabinet,choice:"10"})
  triggerTags(w)
  emit(w,"navigation")
  w.history.pushState(null,"","/research")
  emit(w,"navigation")
  emit(w,"navigation")
  assert.equal(events(w,"page_view").length,2)
  assert.equal(events(w,"page_view")[1][2].page_location,"https://app.unda.pro/research")
})

test("a signed-in policy page is also excluded from Clarity", async t=>{
  const w=await page(t,{url:"https://app.unda.pro/privacy",choice:"10"})
  w.document.body.insertAdjacentHTML("afterbegin",'<main class="cab-body"><nav class="cab-profile"></nav></main>')
  triggerTags(w)
  expectVendors(w,{analytics:true,ads:false,replay:false})
})
test("public policy screens can load masked analytics without an account", async t=>{
  const w=await page(t,{url:"https://app.unda.pro/privacy",choice:"10"})
  w.document.body.insertAdjacentHTML("afterbegin",'<div class="cab-public"><main class="cab-main"><section class="cab-panel" id="part-1"></section></main></div>')
  triggerTags(w)
  expectVendors(w,{analytics:true,ads:false,replay:true})
  assert.equal(w.document.documentElement.dataset.clarityMask,"true")
})
