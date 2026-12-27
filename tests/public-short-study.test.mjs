import assert from "node:assert/strict"
import { test } from "node:test"
import { refreshPolicy } from "../scripts/public/launch.mjs"
import { identity, pages } from "../scripts/public/policies.mjs"

const page = (slug, date, change = html => html) => change('<div class="policy-nav">' + pages[slug].sections.map((_, i) => '<a href="#part-' + (i + 1) + '">' + pages[slug].sections[i][0] + '</a>').join("") +
  "</div></aside>" + pages[slug].sections.map(([title, ...lines], i) => '<section id="part-' + (i + 1) + '"><h2>' + title + "</h2>" + lines.map(line => "<p>" + line + "</p>").join("") + "</section>").join("") +
  '<p class="policy-date">' + identity + "<br>განახლებულია 2026 წლის " + date + " დეკემბერს.</p>")

test("policy pages describe the short study and accept only a known published section", () => {
  for (const [slug, date] of [["terms", 20], ["privacy", 22]]) {
    const html = refreshPolicy(page(slug, date), slug)
    assert.ok(html.includes("<br>" + pages[slug].updated + "</p>"))
    assert.equal(refreshPolicy(html, slug), html)
  }
  assert.throws(() => refreshPolicy(page("terms", 20, html => html.replace("ერთი პოსტის ტექსტსა და ვიზუალის იდეას", "ორი პოსტის ტექსტსა და ვიზუალის იდეას")), "terms"), /Unexpected section/)
  assert.throws(() => refreshPolicy(page("terms", 20, html => html + "<br>განახლებულია 2026 წლის 12 დეკემბერს.</p>"), "terms"), /policy date/)
})
test("the public pages and the cabinet show the same legal text after the release", () => {
  for (const [slug, date] of [["terms", 20], ["privacy", 22]]) {
    const html = refreshPolicy(page(slug, date), slug)
    for (const [title, ...lines] of pages[slug].sections) for (const part of [title, ...lines]) assert.ok(html.includes(part), part.slice(0, 60))
  }
  assert.match(pages.privacy.sections[3].join(" "), /LinkedIn/)
  assert.match(pages.privacy.sections[6].join(" "), /საქართველოს ბანკ/)
})
test("no public text promises the first-week plan for free", () => {
  const free = [...pages.terms.sections[1], ...pages.privacy.sections[1]].join(" ")
  assert.doesNotMatch(free, /პირველი კვირის გეგმ/)
  assert.match(free, /ერთი პოსტის ტექსტსა და ვიზუალის იდეას/)
  // The money-back terms are the ones already published.
  assert.doesNotMatch(JSON.stringify(pages), /ერთ ბრენდზე ერთხელ/)
  assert.match(pages.privacy.sections[6].join(" "), /OpenAI-ს, რომელიც მონაცემებს საქართველოს გარეთ/)
})
