import assert from "node:assert/strict"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { JSDOM } from "jsdom"
import { addContact, stageContact } from "../scripts/public/contact-phone.mjs"

const footer = '<footer class="foot"><div class="policies"><a href="/refunds">გაუქმება და თანხის დაბრუნება</a></div><div class="baseline"></div></footer>'
const phone = '<span>შპს „სააგენტო ასილუმი“ · <a href="tel:+995590903701">+995&nbsp;590&nbsp;90&nbsp;37&nbsp;01</a></span>'
function checkPage(before, after) {
  assert.equal(after.split(phone).length,2)
  assert.equal(after.replace(phone, ""),before)
  const window = new JSDOM(after).window
  try {
    const doc = window.document
    const selector = 'footer.foot .policies > span > a[href="tel:+995590903701"]'
    assert.equal(doc.querySelectorAll('a[href^="tel:"]').length,1)
    const link = doc.querySelector(selector)
    assert.equal(link.textContent.replaceAll("\u00a0"," "),"+995 590 90 37 01")
    assert.equal(link.parentElement.firstChild.textContent,"შპს „სააგენტო ასილუმი“ · ")
    assert.equal(link.parentElement.previousElementSibling.getAttribute("href"),"/refunds")
    assert.equal(doc.querySelector("a a"),null)
    for (const a of doc.querySelectorAll('.policies a')) assert.ok(a.getAttribute('href'))
  } finally { window.close() }
}
test("insert exactly one clickable number next to the legal name",()=>{
  checkPage(footer,addContact(footer))
})
test("reject duplicate or changed footers and previously inserted phone links",()=>{
  for (const input of [footer+footer,footer.replace("/refunds","/other"),addContact(footer),footer.replace("<footer","<nav")])
    assert.throws(()=>addContact(input), /Unexpected UNDA footer/)
})

const fixture = process.env.UNDA_CONTACT_FIXTURE
test("stage exactly five HTML pages while preserving policy content, navigation and checkout",{skip:!fixture},t=>{
  const root = mkdtempSync(join(tmpdir(),"unda-contact-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src = join(root,"input")
  const out = join(root,"result")
  const routes = ["index.html","social/index.html","terms/index.html","privacy/index.html","refunds/index.html"]
  for (const route of routes) {
    mkdirSync(dirname(join(src,route)),{recursive:true})
    copyFileSync(join(fixture,route),join(src,route))
  }
  stageContact(src,out)
  for (const route of routes) {
    const before = readFileSync(join(fixture,route),"utf8")
    assert.equal(readFileSync(join(src,route),"utf8"),before)
    checkPage(before,readFileSync(join(out,route),"utf8"))
  }
  assert.throws(()=>stageContact(src,out), /EEXIST/)
  assert.throws(()=>stageContact(out,join(root,"second")), /Unexpected public source/)
  writeFileSync(join(src,"refunds/index.html"),"modified")
  assert.throws(()=>stageContact(src,join(root,"bad")),/Unexpected public source/)
  assert.equal(existsSync(join(root,"bad")),false)
  writeFileSync(join(src,"index.html.gz"),"stale")
  assert.throws(()=>stageContact(src,join(root,"bad")), /Expected uncompressed/)
  assert.equal(existsSync(join(root,"bad")),false)
})
