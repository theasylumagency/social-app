import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pages, paymentNotice, privacyNotice, identity } from "../scripts/public/policies.mjs"
import { stagePolicies } from "../scripts/public/meta-policies.mjs"

function render(page,notice) {
  const links=page.sections.map(([t],i)=>'<a href="#part-'+(i+1)+'">'+t+'</a>').join("")
  const body=page.sections.map(([t,...paragraphs],i)=>
    '<section id="part-'+(i+1)+'"><h2>'+t+'</h2>'+paragraphs.map(v=>'<p>'+v+'</p>').join("")+'</section>').join("")
  return '<!doctype html><html lang="ka"><title>'+page.title+'</title><main><h1>'+page.title+'</h1><aside>'+links+
    '</aside><article><p class="live-note">'+notice+'</p>'+body+'<p class="policy-date">'+identity+'<br>'+page.updated+'</p></article></main></html>'
}

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"unda-policies-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const previous={pages:structuredClone(pages),paymentNotice}
  const file=slug=>join(root,slug,"index.html")
  const read=slug=>readFileSync(file(slug),"utf8")
  const snapshot=()=>Object.keys(pages).map(read)
  for(const [slug,page] of Object.entries(previous.pages)) {
    mkdirSync(join(root,slug))
    page.sections[0]=["Earlier heading","Earlier text"]
    page.updated="განახლებულია 2027 წლის 1 იანვარს."
    writeFileSync(file(slug),render(page,paymentNotice))
  }
  return {root,previous,read,file,snapshot}
}

test("the cabinet and three public pages share one copy and preserve all section links", t=>{
  const {root,previous,read,snapshot}=fixture(t)
  assert.throws(()=>stagePolicies(root,undefined,true))
  stagePolicies(root,previous)
  const staged=snapshot()
  stagePolicies(root,undefined,true)
  assert.deepEqual(snapshot(),staged)
  for(const [slug,page] of Object.entries(pages)){
    const html=read(slug)
    assert.equal(html,render(page,slug==="privacy"?privacyNotice:paymentNotice))
    for (const [_,id] of html.matchAll(/href="#(part-\d+)"/g)) assert.equal(html.split('id="'+id+'"').length,2)
    assert.match(html,/436259576/)
    assert.match(html,/mailto:hello@unda.pro/)
    if(slug!=="privacy"){
      assert.ok(html.includes('href="/privacy#part-8"'))
      assert.match(html,/Meta Business Suite/)
    }
  }
})

test("Meta permissions, audience research and deletion instructions are distinct from Google and cookie controls",()=>{
  const copy=n=>pages.privacy.sections[n-1].join(" ")
  for(const id of ["part-4","part-8"]) assert.ok(privacyNotice.includes('href="#'+id+'"'))
  for(const item of ["Facebook","Instagram","Zernio","LinkedIn","ამ ანგარიშის დაკავშირება","3 წუთით","7 დღის განმავლობაში","ჩანაცვლებამდე"]) assert.ok(copy(4).includes(item),item)
  assert.match(copy(7),/OpenAI-ს შეიძლება გადავცეთ/)
  assert.match(copy(7),/მოდელების გასაწვრთნელად არ იყენებს/)
  assert.match(copy(8),/მოთხოვნიდან არაუგვიანეს 10 სამუშაო დღისა/)
  assert.match(copy(8),/კაბინეტში შესვლა და ფასიანი გამოწერა საჭირო არ არის/)
  assert.match(copy(8),/სარეკლამო ანგარიშის გათიშვა/)
  assert.match(copy(8),/Business integrations/)
  assert.match(copy(8),/lang="en".*mailto:hello@unda.pro/)
  assert.match(copy(9),/Google Analytics/)
  assert.match(copy(11),/Meta Pixel/)
})

test("unknown last page, malformed anchor, duplicate notice or compressed copy stops all writes", t=>{
  for(const corrupt of [
    (file,html)=>writeFileSync(file,html.replace("Earlier text","edited copy")),
    (file,html)=>writeFileSync(file,html+'<span id="part-1"></span>'),
    (file,html)=>writeFileSync(file,html+'<p class="live-note">'+paymentNotice+'</p>'),
    (file,html)=>writeFileSync(file+".br",html)
  ]) {
    const {root,previous,read,file,snapshot}=fixture(t)
    corrupt(file("refunds"),read("refunds"))
    const before=snapshot()
    assert.throws(()=>stagePolicies(root,previous),/Unexpected policy/)
    assert.deepEqual(snapshot(),before)
  }
})
