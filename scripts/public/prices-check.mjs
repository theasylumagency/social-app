// Offline smoke test against the actual staging directory. No network,
// purchase, social connection, or authenticated account required.
import { JSDOM } from 'jsdom'
import { runInContext } from 'node:vm'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pages } from './policies.mjs'
import { SUBSCRIPTION_PLANS as plans } from '../../src/application/subscriptions/catalog.mjs'
const read = p => readFileSync(join(process.argv[2],p),'utf8')
function ok(value,label) { if(!value) throw Error('Check failed: '+label) }
const script=read('assets/main.js')
for (const path of ['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html']) {
  const html = read(path)
  ok(!/მზა პოსტ|ამჟამად გადახდა სატესტოა/.test(html), path)
  if(path==='index.html'||path==='social/index.html') {
    ok(html.includes('ერთი პოსტის ტექსტს ვიზუალის იდეით') && html.includes('id="launch-go"'),path+' research')
    continue
  }
  const slug=path.split('/')[0]
  const dom=new JSDOM(html)
  const d=dom.window.document
  const banner=d.querySelector('.live-note').textContent
  ok(banner.includes('Flitt')&&banner.includes('საქართველოს ბანკის')&&banner.includes('ერთჯერადად'),slug+' payment')
  if(slug!=='refunds'){
    ok(d.querySelector('.policy-date').textContent.endsWith(pages[slug].updated),slug+' date')
    for (const [i,[title,...copy]] of pages[slug].sections.entries()) {
      if (!copy.join('').includes('ვიზუალის იდეა') && !(slug==='terms' && [3,4].includes(i))) continue
      const part=d.getElementById('part-'+(i+1))
      ok(part.querySelector('h2').textContent===title && JSON.stringify(Array.from(part.querySelectorAll('p'),el=>el.innerHTML))===JSON.stringify(copy),slug+' section '+(i+1))
    }
  }
  dom.window.close()
}
const dom=new JSDOM(read('social/index.html'), {url:'https://unda.pro/social/',runScripts:'outside-only'})
const q=s=>dom.window.document.querySelector(s)
const choose=value=>q('input[value="'+value+'"]').click()
const number=selector=>Number(q(selector).textContent.replace(/\D/g,''))
const hidden=()=>q('#trial').hidden && !q('#checkout').hasAttribute('href') && !q('#ask-plan').hidden
ok(number('#number')===349&&number('#saving')===698,'fallback')
ok(q('#free-plan').textContent.includes('ვიზუალის იდეით') && q('#free-plan a').href==='https://app.unda.pro/research','free')
ok(q('#faq').textContent.includes('LinkedIn')&&q('#faq').textContent.includes('საქართველოს ბანკის'),'channels')
ok(q('#website')&&q('.website-year')&&q('.website-multi'),'website')
runInContext(script,dom.getInternalVMContext())
for (const [plan,monthly] of [['solo',349],['studio',699],['agency',2099]]) {
  choose(plan)
  for (const period of ['month','year']) {
    choose(period)
    const price=monthly*(period==='year'?10:1)
    ok(!q('#trial').hidden && !q('#billing').hidden && q('#extra-brands').hidden,plan+' CTA')
    ok(number('#number')===price&&number('#saving')===monthly*2,plan+' '+period)
    ok(price===plans[plan][period==='year'?'annualPriceGel':'monthlyPriceGel'],plan+' catalog')
    ok(q('#checkout').href==='https://app.unda.pro/sandbox/start?plan='+plan+'&period='+period,plan+' path')
  }
}
choose('expanded')
for (const [n,expected] of [899,1099,1299,1499,1699,1899].entries()){
  choose('month')
  const select=q('#brand-count')
  select.value=String(4+n)
  select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))
  ok(!q('#extra-brands').hidden&&hidden()&&number('#number')===expected,'extra '+n)
  choose('year')
  ok(hidden()&&q('#number').textContent==='ინდივიდუალური ფასი'&&q('#choice').textContent.includes('წლიური'),'extra annual')
}
choose('custom')
ok(q('#extra-brands').hidden&&q('#billing').hidden&&hidden(),'11+')
choose('solo')
choose('month')
ok(!q('#trial').hidden && number('#number')===349 && q('#checkout').getAttribute('href').includes('plan=solo&period=month'),'restore')
dom.window.close()
console.log('PRICING_MATRIX_OK')
