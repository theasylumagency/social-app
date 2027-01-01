import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { pages, paymentNotice } from '../scripts/public/policies.mjs'
import { stageBilling } from '../scripts/public/billing-live.mjs'
import { SUBSCRIPTION_PLANS as plans } from '../src/application/subscriptions/catalog.mjs'

const files = ['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html']
const digest = data => createHash('sha256').update(data).digest('hex').slice(0,12)
const analytics = readFileSync(new URL('../public/unda-analytics.js',import.meta.url),'utf8')
const oldAnalytics = analytics.replace(/const next=u\.pathname==="\/login"[\s\S]*?(?=    if\(u\.pathname==="\/research")/,'if(u.pathname==="/sandbox/start")record("select_plan",u.searchParams.get("plan"))\n')
const oldNotice = 'Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრებათ. პერსონალური შეთავაზების საფასურს საქართველოს ბანკის გვერდზე ერთჯერადად იხდით. ასეთი გადახდა გამოწერის ავტომატურ განახლებას არ რთავს.'
const oldURL = 'https://app.unda.pro/sandbox/start?plan='
const newURL = 'https://app.unda.pro/login?next=%2Fcabinet%3Ftab%3Dsubscription%26plan%3D'
const calculator = 'const rates='+JSON.stringify(plans)+';\n'+
  "if(custom)checkout.removeAttribute('href');\nelse checkout.href='"+oldURL+"'+code+'&period='+period+(slots?'&extra='+slots:'');"
const social = '<div id="trial" hidden><a class="btn darkbtn" id="checkout" href="https://app.unda.pro/">კაბინეტში გაგრძელება <span aria-hidden="true">↗</span></a>'+
  '<p>კაბინეტში შესვლა უფასოა. Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრებათ.</p></div>'+
  '<a href="https://app.unda.pro/research" id="choose-free">კვლევა</a>'+
  '<section id="faq"><details><summary>რას ნიშნავს სატესტო გადახდა?<span aria-hidden="true"></span></summary><p>'+oldNotice+
  ' სოციალური ანგარიშის დაკავშირება რეალურია. სატესტო გადახდა გამოქვეყნებას არ იწყებს.</p></details>'+
  '<p>სატესტო გადახდა საიტის შექმნას ან გამოქვეყნებას ავტომატურად არ იწყებს.</p>'+
  '<p>დადასტურებამდე ორივე თანხას ნახავთ — რამდენია გადასახდელი ახლა და რამდენი იქნება შემდეგი პერიოდის საფასური.</p>'+
  '<p>თუ ეს ადგილი აღარ გჭირდებათ, კაბინეტში, „გამოწერის“ განყოფილებაში, ცალკე გააუქმეთ. ფასი მომდევნო საანგარიშო პერიოდიდან შემცირდება. თუ მანამდე ისევ დაგჭირდათ გაუქმებისთვის მონიშნული ადგილი, ჯერ გააუქმეთ შემცირების მოთხოვნა.</p></section>'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'unda-billing-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for (const name of ['assets','social','terms','privacy','refunds']) mkdirSync(join(root,name))
  const read = file => readFileSync(join(root,file),'utf8')
  const write = (file,data) => writeFileSync(join(root,file),data)
  const snapshot = () => [...files,'assets/main.js','unda-analytics.js'].map(read)
  const previous = structuredClone(pages)
  previous.terms.sections[2] = ['პირადი კაბინეტი და სატესტო გადახდა',oldNotice]
  previous.privacy.sections[4][1] = 'Flitt'
  previous.refunds.sections[2] = ['ავტომატური განახლების გამორთვა','ძველი განახლება']
  previous.terms.updated = previous.privacy.updated = 'განახლებულია 2026 წლის 28 დეკემბერს.'
  delete previous.refunds.updated
  write('assets/main.js',calculator)
  write('unda-analytics.js',oldAnalytics)
  const prefix = '<script defer src="/unda-analytics.js?v='+digest(oldAnalytics)+'"></script>'+
    '<script defer src="/assets/main.js?v='+digest(calculator)+'"></script>'
  write('index.html',prefix+'<a href="/social/">UNDA Social</a>')
  write('social/index.html',prefix+social)
  for (const [key,value] of Object.entries(previous)) {
    const links = value.sections.map(([title],i)=>'<a href="#part-'+(i+1)+'">'+title+'</a>').join('')
    const sections = value.sections.map(([title,...lines],i)=>'<section id="part-'+(i+1)+'"><h2>'+title+'</h2>'+
      lines.map(line=>'<p>'+line+'</p>').join('')+'</section>').join('')
    write(key+'/index.html',prefix+links+'<p class="live-note">'+oldNotice+'</p>'+sections+
      '<p class="policy-date">UNDA<br>'+(value.updated??'განახლებულია 2026 წლის 12 დეკემბერს.')+'</p>')
  }
  return {root,read,write,previous,snapshot}
}

test('public billing changes only the calculator destination and preserves each plan, term and extra seat selection', t => {
  const {root,read,previous,snapshot} = fixture(t)
  assert.throws(()=>stageBilling(root,previous,true),/not staged/)
  stageBilling(root,previous)
  const js = read('assets/main.js')
  assert.equal(js, calculator.replace(oldURL,newURL).replace('&period=','%26period%3D').replace('&extra=','%26extra%3D'))
  assert.equal(read('unda-analytics.js'),analytics)
  const {window} = new JSDOM(read('social/index.html'))
  t.after(()=>window.close())
  const checkout = window.document.getElementById('checkout')
  assert.equal(checkout.href,newURL+'solo%26period%3Dmonth')
  assert.equal(window.document.getElementById('choose-free').href,'https://app.unda.pro/research')
  for(const code of ['solo','studio','agency']) for(const period of ['month','year']) {
    for(let slots=0;slots<=(code==='studio'?6:0);slots++) {
      runInNewContext(js,{checkout,code,period,slots,custom:false})
      const url=new URL(checkout.href)
      assert.equal(url.origin+url.pathname,'https://app.unda.pro/login')
      assert.deepEqual([...url.searchParams],[['next','/cabinet?tab=subscription&plan='+code+'&period='+period+(slots?'&extra='+slots:'')]])
    }
  }
  runInNewContext(js,{checkout,custom:true})
  assert.equal(checkout.hasAttribute('href'),false)
  assert.match(window.document.querySelector('#faq').textContent,/ღილაკით „გადახდა“/)
  for(const name of files) {
    const html=read(name)
    assert.doesNotMatch(html,/Flitt|სატესტო გადახდ|\/sandbox\/start/)
    assert.ok(html.includes('/assets/main.js?v='+digest(js)))
    assert.ok(html.includes('/unda-analytics.js?v='+digest(analytics)))
    if(!['index.html','social/index.html'].includes(name)) assert.ok(html.includes(paymentNotice))
  }
  const refunds=read('refunds/index.html')
  assert.match(refunds,/30 დღე/)
  assert.match(refunds,/ცალკე შეძენილი კრედიტები გარანტიაში არ შედის/)
  assert.match(refunds,/href="#part-3">ვადის დასრულება და განახლება/)
  assert.match(read('privacy/index.html'),/საქართველოს ბანკს/)
  const staged=snapshot()
  stageBilling(root,undefined,true)
  stageBilling(root,previous)
  assert.deepEqual(snapshot(),staged)
})

test('an unexpected asset, duplicate link, legal edit, or precompressed file blocks all staging writes', t => {
  for (const [path,modify] of [
    ['assets/main.js',s=>s.replace('period','slot')],
    ['unda-analytics.js',s=>s+'// edit'],
    ['social/index.html',s=>s+'<a id="checkout"></a>'],
    ['privacy/index.html',s=>s.replace('<h2>გადახდის ინფორმაცია','<h2>updated')],
    ['refunds/index.html',s=>s.replace('30 დღე','10 დღე')],
    ['refunds/index.html.br',()=> 'cached']
  ]) {
    const {root,previous,read,write,snapshot}=fixture(t)
    write(path,modify(path.endsWith('.br')?'':read(path)))
    const before=snapshot()
    assert.throws(()=>stageBilling(root,previous),/Unexpected public billing source/,path)
    assert.deepEqual(snapshot(),before)
  }
})
