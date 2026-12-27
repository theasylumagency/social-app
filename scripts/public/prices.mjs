// Apply once to a private copy of the December site. Preserve the team, launch,
// website offer, analytics, contact dialog, and all unrelated page sections.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages } from './policies.mjs'
import { SUBSCRIPTION_PLANS as plans, MANAGER_EXTRA_MONTHLY_GEL as extra } from '../../src/application/subscriptions/catalog.mjs'

const [, , root, previous] = process.argv
const { pages: old } = await import(pathToFileURL(previous).href)
const digest = text => createHash('sha256').update(text).digest('hex')
function read(name) {
  const f = join(root,name)
  if (!lstatSync(f).isFile() || existsSync(f+'.gz') || existsSync(f+'.br')) throw Error('Invalid asset '+name)
  return readFileSync(f,'utf8')
}
function once(html, pattern, value, reason) {
  const pieces = html.split(pattern)
  if (pieces.length !== 2) throw Error('Unexpected source: '+reason+' ('+(pieces.length-1)+')')
  return pieces.join(value)
}
function answer(html,title,body) {
  const prefix = '<summary>'+title+'<span aria-hidden="true"></span></summary><p>'
  const start = html.indexOf(prefix)
  const end = html.indexOf('</p></details>',start)
  if (start < 0 || end < start || html.slice(start,end).includes('</details>')) throw Error('Unknown FAQ '+title)
  return once(html,html.slice(start,end),prefix+body,title)
}
const before = read('assets/main.js')
if (digest(before) !== '25cccb1b50a23ecb3d33c28ef044b438d72cea810b3a18c0132de81c0cba6c24')
  throw Error('Unknown site calculator')
const range = Array.from({length:plans.agency.brandLimit-plans.studio.brandLimit-1}, (_,i)=>plans.studio.brandLimit+1+i)
const js = once(before,/const rates=\{[\s\S]*?\n  \}\n  (?=q\('\.calculator'\)\.addEventListener)/,`const rates=${JSON.stringify(plans)};
  const amountText=amount=>String(amount).replace(/\\B(?=(\\d{3})+(?!\\d))/g,'\\u00a0');
  const gel=amount=>amountText(amount)+'\\u00a0₾';
  function calculate(){
    const key=q('input[name=brands]:checked').value;
    const yearly=q('input[name=period]:checked').value==='year';
    const expanded=key==='expanded';
    const custom=key==='custom';
    const contact=custom||expanded;
    const individual=custom||(expanded&&yearly);
    const count=Number(q('#brand-count').value);
    const plan=contact?rates.studio:rates[key];
    const amount=expanded?plan.monthlyPriceGel+(count-plan.brandLimit)*${extra}:yearly?plan.annualPriceGel:plan.monthlyPriceGel;
    const name=custom?'10-ზე მეტი ბრენდი':plan.name+' · '+(expanded?count+' ბრენდი':plan.brandLimit===1?'1 ბრენდი':plan.brandLimit+' ბრენდამდე');
    q('#extra-brands').hidden=!expanded;
    q('#billing').hidden=custom;
    q('#trial').hidden=contact;
    const checkout=q('#checkout');
    if(contact)checkout.removeAttribute('href');
    else checkout.href='https://app.unda.pro/sandbox/start?plan='+key+'&period='+(yearly?'year':'month');
    q('#plan').textContent=name;
    q('.cost').classList.toggle('custom',individual);
    q('#number').textContent=individual?'ინდივიდუალური ფასი':gel(amount);
    q('#unit').textContent=individual?'':yearly?'წელიწადში':'თვეში';
    const savings=plan.monthlyPriceGel*12-plan.annualPriceGel;
    q('#saving').textContent=custom?'მოგვწერეთ, რამდენ ბრენდს მართავთ.':
      expanded?(yearly?'დამატებითი ბრენდების წლიურ ფასზე ცალკე შევთანხმდებით.':
        gel(plan.monthlyPriceGel)+' + '+(count-plan.brandLimit)+' × '+gel(${extra})+'. დამატებითი ბრენდების ჩასართავად მოგვწერეთ.'):
      (yearly?'წელიწადში ზოგავთ ':'წლიური გადახდით დაზოგავთ ')+amountText(savings)+'\\u00a0ლარს.';
    q('#choice').textContent=name+(custom?'':individual?' · წლიური': ' · '+gel(amount)+' '+q('#unit').textContent);
    ask.textContent=contact?'შეთავაზების მოთხოვნა':'პაკეტზე მოგვწერეთ';
  }
  `,'calculator')
const css = read('assets/main.css')+`
#extra-brands:not([hidden]) {display:flex; align-items:center; flex-wrap:wrap; gap:.7rem; margin-top:1rem; color:#202c41}
#brand-count {font:inherit; color:inherit; background:white; border:1px solid #a9b7cc; padding:.45em .8em; border-radius:.43rem; min-width:4.4rem}
#brand-count:focus-visible {outline:3px solid #558bea; outline-offset:2px}
#brands {gap:clamp(.25rem, .6vw, .55rem)}
#brands span {white-space:nowrap}
#trial[hidden] + #ask-plan {display:inline-flex}
.quote #saving {height:auto; line-height:1.6}
@media(max-width:380px){#brands span {font-size:.81rem}}
`
const files = {'assets/main.js':js,'assets/main.css':css}
const payment = 'Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრებათ. პერსონალური შეთავაზების საფასურს საქართველოს ბანკის გვერდზე ერთჯერადად იხდით. ასეთი გადახდა გამოწერის ავტომატურ განახლებას არ რთავს.'
const sample = 'შევისწავლით შენს ბიზნესსა და კონკურენტებს, შევადგენთ სოციალური მედიის სტრატეგიას და მოვამზადებთ ერთი პოსტის ტექსტს ვიზუალის იდეით. ნახავ, ვის უნდა ელაპარაკო და რატომ.'
for (const name of ['index.html','social/index.html']) {
  files[name] = once(read(name), /შევისწავლით შენს ბიზნესსა და კონკურენტებს, შევადგენთ სოციალური მედიის სტრატეგიას და დავწერთ ერთ მზა პოსტს\. ნახავ, ვის უნდა ელაპარაკო და რატომ\./, sample, name+' sample')
}
let social = files['social/index.html']
const change = (a,b,key) => { social=once(social,a,b,key) }
change('ვგეგმავთ კვირას, ვამზადებთ პოსტებს და თქვენი თანხმობით ვაქვეყნებთ Facebook-სა და Instagram-ზე.',
       'ვგეგმავთ კვირას და ვამზადებთ პოსტებს Facebook-ისთვის, Instagram-ისთვის და LinkedIn-ისთვის. პოსტებს თქვენი ნებართვით გამოვაქვეყნებთ.', 'channels')
change('ბრენდის შეფასება, კონკურენტებთან შედარება, სტრატეგია და ერთი მზა პოსტი.',
       'ბრენდის შეფასება, კონკურენტებთან შედარება, სტრატეგია და ერთი პოსტის ტექსტი ვიზუალის იდეით.', 'free plan')
change('ფასიან პაკეტებში შედის შემდგომი დაგეგმვა, პოსტების მომზადება, გამოქვეყნება და შედეგების ანალიზი.',
       'ფასიან პაკეტებში შედის კვირის დაგეგმვა, პოსტების მომზადება, თქვენი ნებართვით გამოქვეყნება და შედეგების ანალიზი.', 'paid plan')
change('გადახდა სატესტოა და სავალდებულო არ არის. თანხა არ ჩამოგეჭრებათ.', 'კაბინეტში შესვლა უფასოა. Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრებათ.', 'trial')
social = answer(social,'რის გაკეთება შემიძლია გადახდამდე?', 'რეგისტრაციისა და ანგარიშის დადასტურების შემდეგ უფასოდ შევისწავლით ერთ ბრენდს და შევადარებთ კონკურენტებს. მიიღებთ სტრატეგიას, ერთი პოსტის ტექსტსა და ვიზუალის იდეას. კვირის დაგეგმვა და ვიზუალური მასალის შექმნა ფასიან პაკეტში შედის. კვლევისთვის ბარათი არ გჭირდებათ.')
social = answer(social,'რას ნიშნავს სატესტო გადახდა?',payment+' სოციალური ანგარიშის დაკავშირება რეალურია. სატესტო გადახდა გამოქვეყნებას არ იწყებს.')
social = answer(social,'რომელ სოციალურ ქსელებზე მუშაობს გუნდი?', 'პაკეტში შედის Facebook-ის გვერდი, Instagram-ის პროფესიული ანგარიში და LinkedIn-ის პირადი პროფილი ან კომპანიის გვერდი. გეგმაში თითოეულ პოსტთან ხედავთ, რომელი არხისთვის მომზადდა ის. გამოქვეყნების ჩართვის შემდეგ პოსტს მხოლოდ დაკავშირებულ ანგარიშზე, თქვენი ნებართვით გამოვაქვეყნებთ.')
social = answer(social,'ვინ ამზადებს ფოტოებსა და ვიდეოს?', 'შეგიძლიათ მოგვაწოდოთ თქვენი ფოტოები და ვიდეოები. გუნდი დაგეხმარებათ იდეის შერჩევასა და მასალის დამუშავებაში. AI-ით სურათებისა და ვიდეოს შექმნა შესაძლებელია კაბინეტში შესაბამისი ფუნქციის ხელმისაწვდომობისა და კრედიტების ფარგლებში. ადგილზე გადაღება პაკეტში არ შედის.')
change('<label><input type="radio" name="brands" value="agency"><span>4–10</span></label>',
       '<label><input type="radio" name="brands" value="expanded"><span>4–9</span></label>\n     <label><input type="radio" name="brands" value="agency"><span>10</span></label>', 'brand count')
change('<fieldset id="billing">',`<label id="extra-brands" hidden>რამდენ ბრენდს მართავთ?
      <select id="brand-count">${range.map(n=>'<option value="'+n+'">'+n+'</option>').join('')}</select></label>
    <fieldset id="billing">`,'extra count')
change(/id="number">249(?:\s|&nbsp;|&#160;)*₾/, 'id="number">'+plans.solo.monthlyPriceGel+' ₾','fallback price')
change(/დაზოგავთ 498(?:\s|&nbsp;|&#160;)*ლარს\./, 'დაზოგავთ '+(plans.solo.monthlyPriceGel*12-plans.solo.annualPriceGel)+' ლარს.','fallback savings')
files['social/index.html']=social
function section(parts,i) {
  const [title,...copy]=parts
  return '<section id="part-'+(i+1)+'"><h2>'+title+'</h2>'+copy.map(t=>'<p>'+t+'</p>').join('')+'</section>'
}
for (const slug of ['terms','privacy','refunds']) {
  const path=slug+'/index.html'
  let html=read(path)
  html=once(html, '<p class="live-note">ამჟამად გადახდა სატესტოა. რეალური თანხა არ ჩამოგეჭრებათ. ფასიანი გამოწერისა და თანხის დაბრუნების პირობები რეალური გადახდების ამოქმედებიდან გავრცელდება.</p>', '<p class="live-note">'+payment+'</p>', slug+' payment')
  for (const [i,parts] of pages[slug].sections.entries()) {
    const prior=section(old[slug].sections[i],i), next=section(parts,i)
    if (prior!==next) html=once(html,prior,next,slug+' section '+(i+1))
  }
  if (pages[slug].updated) html=once(html,old[slug].updated,pages[slug].updated,slug+' date')
  files[path]=html
}
for (const [path,html] of Object.entries(files)) {
  if (!path.endsWith('.html')) continue
  let next=html
  for(const asset of ['assets/main.js','assets/main.css']) {
    const url = new RegExp('/'+asset.replace('.','\\.')+'(?:\\?v=[A-Za-z0-9_-]+)?(?=")')
    next=once(next,url,'/'+asset+'?v='+digest(files[asset]).slice(0,12),path+' '+asset)
  }
  if (/მზა პოსტ|ამჟამად გადახდა სატესტოა/.test(next)) throw Error('Stale offer on '+path)
  files[path]=next
}
for (const [path,body] of Object.entries(files)) writeFileSync(join(root,path), body)
