// Run against the isolated staged public site. No network or form submissions.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { pages } from './policies.mjs'
import { SUBSCRIPTION_PLANS as plans } from '../../src/application/subscriptions/catalog.mjs'

const read = path => readFileSync(join(process.argv[2],path),'utf8')
const script = read('assets/main.js')
const asset = '/assets/main.js?v='+createHash('sha256').update(script).digest('hex').slice(0,12)
function ok(value,label){ if(!value) throw Error('UNDA credits: '+label) }
for(const path of ['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html']){
  const html=read(path)
  ok(!/გრაფიკულ\S*\s+კრედიტ/u.test(html),path+' obsolete credits')
  ok(html.split(asset).length===2,path+' asset')
  ok(!/დამატებითი ბრენდების წლიურ ფასზე ცალკე|დამატებითი ბრენდების წლიურ ფასს და|დამატებითი ბრენდების ჩასართავად მოგვწერეთ/.test(html),path+' old rates')
  if(path==='index.html'||path==='social/index.html'){
    ok(html.includes('ერთი პოსტის ტექსტს ვიზუალის იდეით') && html.includes('id="launch-go"'),path+' free study')
    continue
  }
  const doc=new JSDOM(html)
  const d=doc.window.document
  const banner=d.querySelector('.live-note').textContent
  ok(banner.includes('Flitt')&&banner.includes('საქართველოს ბანკის')&&banner.includes('ერთჯერადად'),path+' payment')
  if(path==='terms/index.html'||path==='refunds/index.html'){
    const key=path.split('/')[0]
    for(const [i,[heading,...lines]] of pages[key].sections.entries()){
      const part=d.querySelector('#part-'+(i+1))
      ok(part?.querySelector('h2')?.textContent===heading && JSON.stringify(Array.from(part.querySelectorAll('p'),p=>p.innerHTML))===JSON.stringify(lines),key+' section '+(i+1))
    }
  }
  if(path==='terms/index.html'){
    const part=d.querySelector('#part-5')
    const [title,...body]=pages.terms.sections[4]
    ok(part.querySelector('h2').textContent===title&&JSON.stringify(Array.from(part.querySelectorAll('p'),p=>p.innerHTML))===JSON.stringify(body),'cabinet/public terms')
    for(const phrase of ['200 ₾ თვეში','2 000 ₾ წელიწადში','200 კრედიტით','300 კრედიტს','600-ს','1 800-ს','0,20 ₾','10-წამიანი ვიდეოს შექმნა — 20 კრედიტი','დარჩენილი დღეების პროპორციულად','მომდევნო საანგარიშო პერიოდიდან','ადგილების შემცირების მოთხოვნა']) ok(part.textContent.includes(phrase),'terms '+phrase)
    ok(d.querySelector('.policy-date').textContent.endsWith(pages.terms.updated),'terms date')
  }
  doc.window.close()
}

const dom=new JSDOM(read('social/index.html'),{url:'https://unda.pro/social/',runScripts:'outside-only'})
const q=s=>dom.window.document.querySelector(s)
const choose=value=>q('input[value="'+value+'"]').click()
const number=selector=>Number(q(selector).textContent.replace(/\D/g,''))
const select=q('#brand-count')
const setCount=n=>{
  select.value=String(n)
  select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))
}
ok(q('#post-frequency').textContent.includes('ერთი პოსტი დაგჭირდებათ თუ მთელი სერია, პაკეტის ფასი უცვლელია.'),'weekly plan')
for(const detail of ['1 ილუსტრაცია — 1 კრედიტი','10-წამიანი ვიდეო — 20 კრედიტი','0,20 ₾','საპილოტე','კრედიტები მხოლოდ მზა ვიდეოზე ჩამოგეჭრებათ']) ok(q('#credit-rates').textContent.includes(detail),'unit '+detail)
ok(!q('body').textContent.includes('ვიდეოსთვის კრედიტები არ ჩამოგეჭრებათ'),'outdated pilot wording')
ok(q('#credit-example').textContent.includes('12 ათწამიან ვიდეოსა და 60 ილუსტრაციას'),'initial example')
ok(q('#faq').textContent.includes('200 კრედიტს ყოველთვიურად'),'extra seat')
ok(number('#number')===349&&number('#saving')===698,'initial fallback')
ok(q('#free-plan').textContent.includes('ვიზუალის იდეით')&&q('#free-plan a').href==='https://app.unda.pro/research','free offer')
ok(q('#website')&&q('.website-year')&&q('.website-multi'),'website offer')
ok(q('#faq').textContent.includes('მეოთხე ბრენდი')&&q('#faq').textContent.includes('გააუქმეთ შემცირების მოთხოვნა')&&q('#faq').textContent.includes('საქართველოს ბანკის'),'FAQ')
ok(q('#trial').textContent.includes('Flitt'),'test notice')
ok(Array.from(select.options,o=>o.value).join(',')==='4,5,6,7,8,9','count options')
runInContext(script,dom.getInternalVMContext())
function check(plan,monthly,allowance,slots=0) {
  const key=plan+' '+slots
  for(const period of ['month','year']){
    choose(period)
    const price=monthly*(period==='year'?10:1)
    ok(!q('#trial').hidden&&!q('#billing').hidden&&q('#extra-brands').hidden===!slots,key+' CTA')
    ok(q('#plan').textContent.includes(plans[plan].name),key+' name')
    ok(number('#number')===price&&number('#saving')===monthly*2,key+' '+period+' price')
    ok(!q('#included-credits').hidden&&number('#included-credits')===allowance,key+' credits')
    const example=q('#credit-example')
    const [total,videos,pictures] = example.textContent.replaceAll('\u00a0','').match(/\d+/g).map(Number)
    ok(!example.hidden && total===allowance && videos>0 && pictures>0 && videos*20+pictures===total,key+' sample budget')
    ok(q('#manager-breakdown').hidden===!slots,key+' breakdown visibility')
    if(slots) {
      const parts=period==='year'?'6990₾+'+slots+'×2000₾':'699₾+'+slots+'×200₾'
      ok(q('#manager-breakdown').textContent.replace(/\s/g,'')===parts,key+' breakdown')
      ok(q('#choice').textContent.includes((3+slots)+' ბრენდი'),key+' contact subject')
    }
    const url='https://app.unda.pro/sandbox/start?plan='+plan+'&period='+period+(slots?'&extra='+slots:'')
    ok(q('#checkout').href===url,key+' '+period+' checkout')
  }
}
choose('expanded')
for(const [index,price] of [899,1099,1299,1499,1699,1899].entries()){
  setCount(4+index)
  check('studio',price,800+index*200,1+index)
}
setCount(10)
ok(q('#trial').hidden&&!q('#checkout').hasAttribute('href'),'invalid count')
setCount(9)
choose('custom')
ok(q('#extra-brands').hidden&&q('#billing').hidden&&q('#trial').hidden&&!q('#checkout').hasAttribute('href')&&!q('#ask-plan').hidden,'11+')
ok(!q('body').textContent.includes('ვიდეოსთვის კრედიტები არ ჩამოგეჭრებათ'),'outdated pilot wording')
ok(q('#credit-example').hidden&&q('#included-credits').hidden&&q('#manager-breakdown').hidden,'11+ details')
for(const [plan,monthly,allowance] of [['agency',2099,1800],['studio',699,600],['solo',349,300]]){
  choose(plan)
  check(plan,monthly,allowance)
}
choose('month')
ok(number('#number')===349&&q('#checkout').getAttribute('href').includes('plan=solo&period=month'),'restore')
dom.window.close()
console.log('PUBLIC_CREDITS_MATRIX_OK')
