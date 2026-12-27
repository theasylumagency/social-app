// Apply to a private staging copy of the 27 December pricing release. Only the
// calculator, two FAQ entries, terms section 5 and main.js asset URLs change.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages } from './policies.mjs'
import {
  SUBSCRIPTION_PLANS as plans,
  MANAGER_EXTRA_MONTHLY_GEL as month,
  MANAGER_EXTRA_ANNUAL_GEL as year,
  MANAGER_EXTRA_CREDITS as credits
} from '../../src/application/subscriptions/catalog.mjs'

const [, , root, previous] = process.argv
const { pages: old } = await import(pathToFileURL(previous).href)
const digest = body => createHash('sha256').update(body).digest('hex')
function read(name) {
  const path = join(root,name)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || existsSync(path+'.gz') || existsSync(path+'.br')) throw Error('Invalid asset '+name)
  return readFileSync(path,'utf8')
}
function replace(html, pattern, value, label) {
  const pieces = html.split(pattern)
  if (pieces.length !== 2) throw Error('Unexpected source: '+label)
  return pieces.join(value)
}
const script = read('assets/main.js')
const revision = digest(script)
if (revision !== '7ddfe6675d8a0b59699ed1f5afe6aff2bf88918f4d584e41c40bea3b38400ea5')
  throw Error('Unexpected calculator revision')

// Keep the standard checkout URL unchanged. An extra is a slot above the
// three in Manager, never the total number of brands. Server validates again.
const calculator = `const rates=${JSON.stringify(plans)};
  const extra=${JSON.stringify({month,year,credits})};
  const amountText=amount=>String(amount).replace(/\\B(?=(\\d{3})+(?!\\d))/g,'\\u00a0');
  const gel=amount=>amountText(amount)+'\\u00a0₾';
  function calculate(){
    const key=q('input[name=brands]:checked').value;
    const period=q('input[name=period]:checked').value;
    const yearly=period==='year';
    const expanded=key==='expanded';
    const count=Number(q('#brand-count').value);
    const invalid=expanded&&(!Number.isInteger(count)||count<=rates.studio.brandLimit||count>=rates.agency.brandLimit);
    const custom=key==='custom'||invalid;
    const code=expanded||custom?'studio':key;
    const plan=rates[code];
    const slots=expanded&&!invalid?count-plan.brandLimit:0;
    const monthly=plan.monthlyPriceGel+slots*extra.month;
    const annual=plan.annualPriceGel+slots*extra.year;
    const amount=yearly?annual:monthly;
    const name=custom?(invalid?'აირჩიეთ ბრენდების რაოდენობა':'10-ზე მეტი ბრენდი'):
      plan.name+' · '+(expanded?count+' ბრენდი':plan.brandLimit===1?'1 ბრენდი':plan.brandLimit+' ბრენდამდე');
    q('#extra-brands').hidden=!expanded;
    q('#billing').hidden=custom;
    q('#trial').hidden=custom;
    const checkout=q('#checkout');
    if(custom)checkout.removeAttribute('href');
    else checkout.href='https://app.unda.pro/sandbox/start?plan='+code+'&period='+period+(slots?'&extra='+slots:'');
    q('#plan').textContent=name;
    q('.cost').classList.toggle('custom',custom);
    q('#number').textContent=custom?'ინდივიდუალური ფასი':gel(amount);
    q('#unit').textContent=custom?'':yearly?'წელიწადში':'თვეში';
    const breakdown=q('#manager-breakdown'),included=q('#included-credits');
    if(breakdown){
      breakdown.hidden=!slots;
      breakdown.textContent=slots?gel(yearly?plan.annualPriceGel:plan.monthlyPriceGel)+' + '+slots+' × '+gel(extra[period]):'';
    }
    if(included){
      included.hidden=custom;
      included.textContent=custom?'':(plan.visualCredits+slots*extra.credits)+' გრაფიკული კრედიტი თვეში';
    }
    q('#saving').textContent=custom?'მოგვწერეთ, რამდენ ბრენდს მართავთ.':
      (yearly?'წელიწადში ზოგავთ ':'წლიური გადახდით დაზოგავთ ')+amountText(12*monthly-annual)+'\\u00a0ლარს.';
    q('#choice').textContent=name+(custom?'':' · '+gel(amount)+' '+q('#unit').textContent);
    ask.textContent=custom?'შეთავაზების მოთხოვნა':'პაკეტზე მოგვწერეთ';
  }
  `
const js=replace(script,/const rates=\{[\s\S]*?\n  \}\n  (?=q\('\.calculator'\)\.addEventListener)/,calculator,'calculator')
const output={'assets/main.js':js}
for(const name of ['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html']){
  output[name]=replace(read(name),'/assets/main.js?v='+revision.slice(0,12),'/assets/main.js?v='+digest(js).slice(0,12),name+' main.js')
}

let social=replace(output['social/index.html'],'<p id="saving">',
  `<p id="manager-breakdown" hidden></p>
   <p id="included-credits">${plans.solo.visualCredits} გრაფიკული კრედიტი თვეში</p>
   <p id="saving">`,'quote')
const faq='<details><summary>შეიძლება რამდენიმე ბრენდის მართვა?<span aria-hidden="true"></span></summary>'
const question=(title,body)=>'<details><summary>'+title+'<span aria-hidden="true"></span></summary><p>'+body+'</p></details>'
const annual=String(year).replace(/\B(?=(\d{3})+(?!\d))/g,' ')
const more=question('როგორ დავამატო მეოთხე ბრენდი?',
  `Manager მოიცავს სამ ბრენდს. კაბინეტში შეგიძლიათ შეიძინოთ კიდევ ექვსამდე ადგილი. თითოეული ადგილი ღირს ${month} ₾ თვეში ან ${annual} ₾ წელიწადში და მოიცავს ${credits} გრაფიკულ კრედიტს ყოველთვიურად. მოქმედი გამოწერისას მხოლოდ დარჩენილი დღეების საფასურს გადაიხდით. მაგალითად, თუ 30 დღიდან 15 დღე დარჩა, მეოთხე ბრენდის დამატება მიმდინარე თვეში ${month/2} ₾ დაგიჯდებათ. დადასტურებამდე ორივე თანხას ნახავთ — რამდენია გადასახდელი ახლა და რამდენი იქნება შემდეგი პერიოდის საფასური.`)+
  question('როგორ შევამცირო ბრენდების რაოდენობა?',
  'ბრენდის არქივში გადატანისას მისი ისტორია ინახება. გამოთავისუფლებულ ადგილს სხვა ბრენდისთვის დამატებითი ხარჯის გარეშე გამოიყენებთ. თუ ეს ადგილი აღარ გჭირდებათ, კაბინეტში, „გამოწერის“ განყოფილებაში, ცალკე გააუქმეთ. ფასი მომდევნო საანგარიშო პერიოდიდან შემცირდება. თუ მანამდე ისევ დაგჭირდათ გაუქმებისთვის მონიშნული ადგილი, ჯერ გააუქმეთ შემცირების მოთხოვნა.')
output['social/index.html']=replace(social,faq,more+faq,'Manager FAQ')

function termsSection(source) {
  const [title,...copy]=source.terms.sections[4]
  if(title!=='ტარიფი და გადახდა') throw Error('Unexpected terms section')
  return '<section id="part-5"><h2>'+title+'</h2>'+copy.map(p=>'<p>'+p+'</p>').join('')+'</section>'
}
output['terms/index.html']=replace(output['terms/index.html'],termsSection(old),termsSection(pages),'terms section 5')
if(old.terms.updated!==pages.terms.updated) {
  output['terms/index.html']=replace(output['terms/index.html'],old.terms.updated,pages.terms.updated,'terms date')
}
for(const [path,body] of Object.entries(output)) writeFileSync(join(root,path),body)
