import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { pages } from '../scripts/public/policies.mjs'
import { stage, updateSocial } from '../scripts/public/teams28.mjs'
import { SUBSCRIPTION_PLANS as plans } from '../src/application/subscriptions/catalog.mjs'

const questions = ['რა დაგჭირდებათ ჩემგან დასაწყისში?', 'რამდენ პოსტს მივიღებ კვირაში?',
  'შეიძლება პოსტი ჩემი თანხმობის გარეშე გამოქვეყნდეს?', 'რომელ სოციალურ ქსელებზე მუშაობს გუნდი?',
  'ვინ ამზადებს ფოტოებსა და ვიდეოს?', 'როგორ იხარჯება კრედიტები?', 'როგორ დავამატო მეოთხე ბრენდი?']
const demo = '<section id="week"><p>„თიხა“ გამოგონილი სახელოსნოა.</p><button role="tab" id="day">სამუშაო კვირა</button></section>'
const social = demo+'<section id="team"><div class="section-heading"><h2 id="team-title">ოთხი აზრი, ერთი ხელმოწერა</h2><p>ოთხივე როლს AI ასრულებს.</p></div>'+
  '<div class="team-roles"></div><p class="team-kind"></p><figure class="team-sketch"><figcaption>ესკიზი</figcaption></figure><p class="team-note"></p></section>'+
  '<p id="credit-rates">10-წამიანი ვიდეო — 30 კრედიტი</p><p id="credit-example">8 ათწამიანი ვიდეო</p>'+
  '<section id="faq">'+questions.map(q=>'<details><summary>'+q+'<span aria-hidden="true"></span></summary><p>ტექსტი</p></details>').join('')+'</section>'

test('the Social demo keeps existing controls and isolates team roles, approvals and credits', () => {
  const result=updateSocial(social)
  assert.equal(updateSocial(result),result)
  const dom=new JSDOM(result)
  const d=dom.window.document
  assert.equal(d.querySelectorAll('[role="tab"]').length,1)
  assert.equal(d.querySelectorAll('#team [data-role]').length,6)
  assert.equal(d.querySelectorAll('details').length,questions.length+3)
  assert.match(d.querySelector('#team').textContent,/Instagram-ის სპეციალისტი/)
  assert.match(d.querySelector('#credit-rates').textContent,/1–3 გამოსახულება და ცალკე დაადასტურეთ/)
  assert.match(d.querySelector('#credit-example').textContent,/12 ათწამიან ვიდეოსა და 60 ილუსტრაციას/)
  assert.match(d.querySelector('#faq').textContent,/ხელახლა გენერაცია ახალი შეკვეთაა/)
  assert.doesNotMatch(result,/30 კრედიტი|ოთხივე როლს|<script|onclick=/)
  dom.window.close()
  assert.throws(()=>updateSocial(social+social),/Unexpected/)
  assert.throws(()=>updateSocial(social.replace(questions[1],'')),/Unexpected/)
})

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'unda-teams-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const sub of ['assets','social','terms','privacy','refunds'])mkdirSync(join(root,sub))
  const prior=structuredClone(pages)
  prior.terms.updated=prior.privacy.updated='განახლებულია 2026 წლის 27 დეკემბერს.'
  prior.terms.sections[4][3]='10-წამიანი ვიდეოს შექმნა — 30 კრედიტი'
  prior.privacy.sections[6].splice(-2,1)
  const read=name=>readFileSync(join(root,name),'utf8')
  const write=(name,value)=>writeFileSync(join(root,name),value)
  const js='const rates='+JSON.stringify(plans)+'; const videos=Math.floor(total*0.8/30); const pictures=(total-videos*30)/1;'
  const ref=name=>'/assets/'+name+'?v='+createHash('sha256').update(read('assets/'+name)).digest('hex').slice(0,12)
  write('assets/main.js',js)
  write('assets/team.js','// team')
  write('assets/team.css','/* team */')
  const prefix='<script src="'+ref('main.js')+'"></script>'
  write('social/index.html', prefix+'<script src="'+ref('team.js')+'"></script><link href="'+ref('team.css')+'">'+social)
  write('index.html',prefix+'კვირის დასაწყისში იცით, რაზე ვწერთ, ვისთვის და რატომ ავირჩიეთ ეს თემა. ხედავთ ტექსტსა და ვიზუალს. შეგიძლიათ დაადასტუროთ, ცვლილება მოითხოვოთ ან პოსტი გამოტოვოთ. გუნდი დადასტურებულ პოსტებს აქვეყნებს. გიჩვენებთ შედეგებს და გთავაზობთ, რა შევცვალოთ შემდეგ კვირაში.')
  write('refunds/index.html',prefix+'არ შეიცვალოს')
  for(const key of ['terms','privacy'])write(key+'/index.html',prefix+prior[key].sections.map(([title,...lines],i)=>
    '<section id="part-'+(i+1)+'"><h2>'+title+'</h2>'+lines.map(p=>'<p>'+p+'</p>').join('')+'</section>').join('')+prior[key].updated)
  return {root,read,write,prior,ref}
}

test('30 → 20 updates the calculator, initial quote, five asset references and the shared notices exactly once',t=>{
  const {root,read,prior,ref}=fixture(t)
  stage(root,prior)
  assert.match(read('assets/main.js'),/0\.8\/20\); const pictures=\(total-videos\*20\)\/1;/)
  assert.match(read('terms/index.html'),/10-წამიანი ვიდეოს შექმნა — 20 კრედიტი/)
  assert.match(read('privacy/index.html'),/Google-ს გადავცემთ ვიდეოს დავალებას/)
  assert.ok(read('refunds/index.html').endsWith('არ შეიცვალოს'))
  const files=['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html']
  const before=files.map(read)
  for(const page of before)assert.equal(page.split(ref('main.js')).length,2)
  stage(root,prior)
  assert.deepEqual(files.map(read),before)
})
test('refuse a different policy or calculator before writing the first file',t=>{
  for(const path of ['privacy/index.html','assets/main.js','social/index.html']) {
    const {root,read,write,prior}=fixture(t)
    write(path,'updated independently')
    const before=read('index.html')
    assert.throws(()=>stage(root,prior),/Unexpected/)
    assert.equal(read('index.html'),before)
    assert.equal(read(path),'updated independently')
  }
})
