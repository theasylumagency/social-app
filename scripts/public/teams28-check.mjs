// Reuse the existing per-plan matrix (including checkout, annual totals and
// all Manager capacities). Script execution stays in a disposable JSDOM.
import './video27-check.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { pages } from './policies.mjs'

const read = file => readFileSync(join(process.argv[2],file),'utf8')
const home = read('index.html')
assert.match(home,/გუნდთან ერთად ადგენთ მიზანს/)
const dom = new JSDOM(read('social/index.html'),{url:'https://unda.pro/social/',runScripts:'outside-only'})
const doc = dom.window.document
const text = id=>doc.getElementById(id).textContent
assert.match(text('week'),/Instagram-ის პოსტად/)
assert.match(text('credit-rates'),/1–3 გამოსახულება/)
assert.match(text('faq'),/ხელახლა გენერაცია ახალი შეკვეთაა/)
assert.match(text('faq'),/გამოსახულებებისთვის 50/)
assert.match(text('faq'),/1–3 გამოსახულება/)
assert.doesNotMatch(doc.body.textContent,/გეგმის დამტკიცებით იწყება|ოთხივე როლს AI|10-წამიანი ვიდეო(?:ს შექმნა)? — 30 კრედიტი/)
assert.equal(doc.querySelectorAll('#faq details[data-team28]').length,3)
assert.equal(doc.querySelectorAll('#team [role="tab"]').length,0)
const buttons=[...doc.querySelectorAll('#team [data-role]')]
const marks=[...doc.querySelectorAll('#team [data-trace]')]
assert.deepEqual(buttons.map(el=>el.dataset.role),['research','week','idea','author','editor','owner'])
assert.deepEqual(new Set(marks.map(el=>el.dataset.trace)),new Set(buttons.map(el=>el.dataset.role)))
runInContext(read('assets/team.js'),dom.getInternalVMContext())
for (const btn of buttons) {
  btn.click()
  assert.equal(btn.getAttribute('aria-pressed'),'true')
  for(const mark of marks) assert.equal(mark.classList.contains('dim'), mark.dataset.trace!==btn.dataset.role)
  btn.click()
  assert.equal(doc.querySelectorAll('#team .dim').length,0)
}
dom.window.close()
const privacy = new JSDOM(read('privacy/index.html'))
const d = privacy.window.document
assert.ok(d.querySelector('.policy-date').textContent.endsWith(pages.privacy.updated))
const i = pages.privacy.sections.findIndex(([title])=>title==='მომწოდებლები და მონაცემების გადაცემა')
assert.deepEqual([...d.querySelectorAll('#part-'+(i+1)+' p')].map(p=>p.innerHTML),pages.privacy.sections[i].slice(1))
privacy.window.close()
console.log('PUBLIC_TEAMS28_OK')
