import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { BrandDossierView } from "../src/app/brand-dossier"
import { StrategyReport } from "../src/app/workspace/strategy-client"
import { emptyDiscovery, publicDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import { understanding } from "./brand-discovery-fixture"
import { approvedStrategy } from "./social-strategy-fixture"

const at = "2026-12-31T17:00:00.000Z"
const website = "https://workshop.ge/"
function discovery() {
  const payload = emptyDiscovery({ website, language: "ka", notes: "" })
  payload.understanding = structuredClone(understanding)
  return payload
}

test("the dossier distinguishes a sourced situation from tentative stages and an alternate reading", () => {
  const payload = discovery()
  const html = () => renderToStaticMarkup(createElement(BrandDossierView, { payload: publicDiscoveryPayload(payload) }))
  const u = payload.understanding!
  delete u.experience
  assert.doesNotMatch(html(), /რას შეიძლება გრძნობდეს/)
  const exactExcerpt = "შეფასებისთვის გამოგვიგზავნეთ დაზიანების ფოტო."
  const privateSource = "დამკვეთის პირადი ჩანაწერი"
  payload.sources.push({ key: "s1", title: "შეფასება", text: exactExcerpt, url: website, capturedAt: at },
    { key: "founder", title: "ჩანაწერი", text: privateSource, url: null, capturedAt: at })
  const row = {
    sourceKey: "s1", exactExcerpt, person: "ჩანთის პატრონი", situation: "ნივთის ფოტოს აგზავნის შესაფასებლად.",
    before: "შეიძლება ნერვიულობდეს.", during: "შეიძლება იმედი გაუჩნდეს.", after: null,
    alternative: "ფოტოს გადაღება შესაძლოა გაუჭირდეს.",
  }
  u.experience = [row, { ...row, sourceKey: "founder", exactExcerpt: privateSource }]
  u.proposedVoice = { manner: "internal", sample: "unapproved sample", transfer: "unapproved transfer" }
  const report = html()
  for (const value of [exactExcerpt, row.person, row.situation, row.before, row.during, row.alternative,
    "ვარაუდის სახით", "შემდეგ", "ამ ეტაპზე საკმარისი ინფორმაცია არ გვაქვს."]) assert.ok(report.includes(value))
  assert.ok(!report.includes(privateSource))
  assert.doesNotMatch(report, /unapproved/)
})

test("the proposal and approved strategy show intended recall and its reversal test, never a council draft", () => {
  const strategy = approvedStrategy({ sessionId: "one", revision: 1, confirmedAt: at, payload: discovery() })
  const html = () => renderToStaticMarkup(createElement(StrategyReport, { strategy }))
  const memory = { audience: "მფლობელი", moment: "ხელოსნის არჩევისას", desiredFeeling: "არჩევანში თავდაჯერება",
    reason: "წინასწარი შეფასება", voice: "ავუხსნათ შეფასების საზღვრები", test: "ვკითხოთ, რა ახსოვს",
    reconsiderIf: "თუ წინასწარი შეფასება გარანტიად აღიქვა." }
  strategy.payload.council = { brand: { decision: "", basis: "", tradeoff: "", reversibleTest: "",
    brandMemory: { ...memory, desiredFeeling: "private draft" } } }
  const proposal = strategy.payload.proposal!
  assert.doesNotMatch(html(), /სასურველი განცდა|private draft/)
  proposal.brandMemory = null
  assert.doesNotMatch(html(), /სასურველი განცდა|private draft/)
  proposal.brandMemory = memory
  for (const status of ["proposed", "approved"] as const) {
    strategy.status = status
    const report = html()
    assert.match(report, /სასურველი განცდა ბრენდის გახსენებისას/)
    for (const value of Object.values(memory)) assert.ok(report.includes(value))
    assert.doesNotMatch(report, /private draft/)
  }
})

test("a decision guide displays the verification and limits together, never raw private material",()=>{
  const p=discovery()
  const html=()=>renderToStaticMarkup(createElement(BrandDossierView,{payload:publicDiscoveryPayload(p)}))
  const title="რა ეხმარება ადამიანს არჩევანის გაკეთებაში?"
  assert.ok(!html().includes(title))
  const exactExcerpt="დეტალის კოდი მითითებულია ეტიკეტზე."
  const row={sourceKey:"s1",exactExcerpt,category:"სათადარიგო ნაწილები",decision:"საჭიროა დაზიანებული ნაწილის შეცვლა.",
    criteria:"სახელები შეიძლება ემთხვეოდეს. შეადარეთ კოდები.",verify:"რომელი კოდი აწერია ძველ დეტალს?",limits:"თავსებადობა დასაზუსტებელია."}
  p.sources.push({key:"s1",title:"დეტალები",url:website,text:exactExcerpt,capturedAt:at})
  p.understanding!.decisionGuides=[row]
  const report=html()
  for(const text of [title,exactExcerpt,row.category,row.decision,row.criteria,row.verify,row.limits])assert.ok(report.includes(text))
  p.input.notes=row.limits
  assert.ok(!html().includes(title))
})
