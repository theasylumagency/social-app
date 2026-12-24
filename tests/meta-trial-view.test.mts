import assert from "node:assert/strict"
import test from "node:test"
import { JSDOM } from "jsdom"
import { trialHtml, type TrialView } from "../src/infrastructure/web/meta-trial-view"

function render(view: TrialView) {
  const { document } = new JSDOM(trialHtml(view)).window
  assert.equal(document.documentElement.lang, "ka")
  assert.equal(document.querySelector('meta[name=referrer]')?.getAttribute("content"),
    document.forms.length ? "same-origin" : "no-referrer")
  assert.equal(document.querySelectorAll("main h1").length, 1)
  assert.equal(document.querySelector("script,link,img,iframe,object,embed,[src],[onload],[onclick],[formaction]"), null)
  assert.doesNotMatch(document.querySelector("style")!.textContent, /url\(|@import/i)
  for (const form of document.forms) {
    assert.equal(form.method, "post")
    assert.equal(form.getAttribute("action"), "/api/meta/trial")
  }
  return document
}

test("the trial starts with a local, explicit POST and is read-only", () => {
  const doc = render({ step: "intro" })
  assert.equal(doc.forms.length, 1)
  assert.equal(doc.querySelector("form button[name=action]")?.getAttribute("value"), "start")
  assert.match(doc.body.textContent, /დროებითი წვდომით/)
  assert.match(doc.body.textContent, /არაფერი გამოქვეყნდება/)
  assert.match(doc.body.textContent, /business_management.*ცვლილებებსაც უშვებს/)
  assert.match(doc.body.textContent, /მხოლოდ მონაცემებს წაიკითხავს/)
  assert.match(doc.body.textContent, /მუდმივი კავშირი არ შეიქმნება/)
  assert.match(doc.body.textContent, /5 წუთ/)
  assert.match(doc.body.textContent, /Meta-ში გაცემული თანხმობა ძალაში რჩება/)
  assert.equal(doc.links.length, 1)
  assert.equal(doc.links[0]?.getAttribute("href"), "/cabinet?tab=connections")
})

test("the only outbound link is a Facebook authorization URL with referrer suppressed", () => {
  const url = "https://www.facebook.com/v27.0/dialog/oauth?client_id=5&config_id=6&redirect_uri=https%3A%2F%2Fapp.unda.pro%2Fapi%2Fmeta%2Fcallback&response_type=code&state=example"
  const doc = render({ step: "login", url })
  assert.equal(doc.forms.length, 0)
  assert.equal(doc.links[0]?.getAttribute("href"), url)
  assert.equal(doc.links[0]?.getAttribute("rel"), "noreferrer")
  assert.match(doc.body.innerHTML, /&amp;config_id=/)
  assert.match(doc.body.textContent, /მონიშნე მხოლოდ/)
  assert.deepEqual(Array.from(doc.querySelectorAll("bdi"), b => b.textContent), ["The asylum Agency", "UNDA"])
  assert.match(doc.body.textContent, /5 წუთ/)
  assert.match(doc.body.textContent, /Meta-ში გაცემული თანხმობა ძალაში რჩება/)
  for (const invalid of ["javascript:alert(1)", "garbage", url.replace("https:", "http:"),
    url.replace(".com/", ".com.bad.example/"), url.replace("www.", "test@www."),
    url.replace(".com/", ".com:9000/"), url.replace("/dialog/oauth", "/l.php"),
    url + "&access_token=shouldNeverRender", url + "#shouldNeverRender", url + "&state=shouldNeverRender"]) {
    const refused = render({ step: "login", url: invalid })
    assert.deepEqual(Array.from(refused.links, a => a.getAttribute("href")), ["/api/meta/trial", "/cabinet?tab=connections"])
    assert.doesNotMatch(refused.documentElement.outerHTML, /shouldNeverRender/)
  }
})

test("only the trial reference and the requested action are submitted for the matched Page", () => {
  const name = 'UNDA </bdi><script>alert(1)</script><img src=x onload="bad"> & Café'
  const trial = 'opaque"><input name="pageId" value="bad'
  const doc = render({ step: "confirm", name, trial })
  assert.equal(doc.querySelector("bdi")?.textContent, name)
  assert.equal(doc.forms.length, 1)
  assert.equal(doc.querySelectorAll("input").length, 1)
  assert.equal(doc.querySelector<HTMLInputElement>('input[type=hidden][name=trial]')?.value, trial)
  assert.deepEqual(Array.from(doc.querySelectorAll("button[name=action]"), b => b.getAttribute("value")), ["confirm", "cancel"])
  assert.equal(doc.links.length, 0)
  const final = render({ step: "success", name })
  assert.equal(final.querySelector("bdi")?.textContent, name)
  assert.equal(final.forms.length, 0)
  assert.equal(final.links[0]?.getAttribute("href"), "/cabinet?tab=connections")
  assert.match(final.body.textContent, /არსებული კავშირები უცვლელია/)
  assert.equal(final.querySelector("h1")?.textContent, "პირდაპირი წვდომა დადასტურდა")
  assert.match(final.body.textContent, /Meta-სგან მიღებულ სიაში იპოვა, წინასწარ ცნობილი ID-ით ძიების გარეშე/)
  assert.match(final.body.textContent, /დროებითი წვდომა დასრულდა/)
  assert.match(final.body.textContent, /Meta-ში გაცემული თანხმობა ძალაში რჩება/)
})

test("failure and cancellation views provide local recovery with no resubmission", () => {
  for (const reason of ["cancelled", "expired", "unavailable", "limited", "missing", "permissions", "empty"] as const) {
    const doc = render({ step: "error", reason })
    assert.equal(doc.forms.length, 0)
    assert.deepEqual(Array.from(doc.links, a => a.getAttribute("href")),
      [...(reason === "cancelled" ? [] : ["/api/meta/trial"]), "/cabinet?tab=connections"])
  }
})

test("missing grants and an empty discovery list explain different recovery steps", () => {
  const rights = render({ step: "error", reason: "permissions" })
  assert.match(rights.body.textContent, /სამივე უფლება/)
  assert.match(rights.body.textContent, /გვერდების სიის ნახვა, გვერდის მონაცემების წაკითხვა და ბიზნესის მართვა/)
  const empty = render({ step: "error", reason: "empty" })
  assert.match(empty.body.textContent, /ცარიელი სია/)
  assert.match(empty.body.textContent, /როლი.*The asylum Agency.*UNDA/)
  assert.doesNotMatch(empty.body.textContent, /პირდაპირი წვდომა დადასტურდა/)
})
