import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { notice, revisePrivacy } from "../scripts/public/google-privacy.mjs"
import { pages } from "../scripts/public/policies.mjs"

test("Google notice explains access, tag check, temporary data, reports and removal",()=>{
  const html = notice(pages.privacy)
  for (const term of ["Google-ით","ცალკე თანხმობას","მხოლოდ Google Analytics-ის მონაცემების წაკითხვის",
    "ტეგის შემოწმებას","არჩევანს თქვენ ადასტურებთ","15 წუთი","ვადაგასულ","დაშიფრულ",
    "არქივში","https://myaccount.google.com/connections","Google-მა დაადასტურა","ხელოვნური ინტელექტის"])
    assert.ok(html.includes(term),term)
  const providers = pages.privacy.sections.find(([heading])=>heading==="მომწოდებლები და მონაცემების გადაცემა").join(" ")
  assert.match(providers,/Google-ს გადავცემთ ვიდეოს დავალებასა და იმავე ბრენდის თქვენ მიერ შერჩეულ 1–3 გამოსახულებას/)
  assert.match(providers,/სცენართან შედარებას ცალკე მოითხოვთ/)
  assert.equal(pages.privacy.sections.length,11)
  assert.equal(pages.privacy.updated,"განახლებულია 2026 წლის 28 დეკემბერს.")
})
test("reject missing, duplicate or different sections and refuse a second application",()=>{
  const prefix = '<a href="#part-9">GA4</a>'
  const section = '<section id="part-9">changed</section>'
  const suffix = '<section id="part-10"></section><p class="policy-date"><br>განახლებულია 2026 წლის 15 დეკემბერს.</p>'
  for (const page of [prefix+suffix, prefix+section+section+suffix, prefix+notice(pages.privacy)+suffix])
    assert.throws(()=>revisePrivacy(page))
  assert.throws(()=>revisePrivacy(prefix+section+suffix), /Unexpected existing/)
})
const fixture=process.env.UNDA_WEBPLAN_PRIVACY
test("change exactly part 9 and date on webplan HTML",{skip:fixture?false:"Use UNDA_WEBPLAN_PRIVACY for a webplan page"},()=>{
  const old = readFileSync(fixture,"utf8")
  const next = revisePrivacy(old)
  const current = notice(pages.privacy)
  const original = old.match(/<section id="part-9">[\s\S]*?<\/section>/)[0]
  assert.ok(next.includes(current))
  assert.equal(next.replace(current,()=>original).replace(pages.privacy.updated,"განახლებულია 2026 წლის 15 დეკემბერს."),old)
  assert.throws(()=>revisePrivacy(next))
  assert.throws(()=>revisePrivacy(old.replace("<br>განახლებულია", "<br>სხვა თარიღი")))
})

test("revise the Google review notice only with a matching date and original wording",()=>{
  const review = notice(pages.privacy).replace(
    "Google-მა დაადასტურა UNDA-ს მოთხოვნა ანალიტიკის მონაცემების წაკითხვაზე.",
    "ამ ეტაპზე კავშირი სატესტოა და ყველა ტარიფზე მხოლოდ სატესტო სიაში დამატებული Google ანგარიშებისთვის მუშაობს.")
  const date = "განახლებულია 2026 წლის 17 დეკემბერს."
  const input = '<a href="#part-9">GA4</a>' + review +
    '<section id="part-10"></section><p class="policy-date"><br>'+date+'</p>'
  const output = revisePrivacy(input)
  assert.equal(output,input.replace(review,()=>notice(pages.privacy)).replace(date,pages.privacy.updated))
  assert.throws(()=>revisePrivacy(input.replace(date,"განახლებულია 2026 წლის 15 დეკემბერს.")))
  assert.throws(()=>revisePrivacy(input.replace("სატესტო სიაში","სიაში")))
  assert.throws(()=>revisePrivacy(output))
})
