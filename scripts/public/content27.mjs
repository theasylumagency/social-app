// Apply to the staged Manager site, never a live web root. Verify old terms
// and the calculator before updating any file. Leave other page edits intact.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages } from './policies.mjs'
import {
  SUBSCRIPTION_PLANS as plans, MANAGER_EXTRA_CREDITS, MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_ANNUAL_GEL,
  CREDIT_UNIT_TETRI, IMAGE_CREDITS, VIDEO_10S_CREDITS
} from '../../src/application/subscriptions/catalog.mjs'

const [, , root, previous] = process.argv
const { pages: prior } = await import(pathToFileURL(previous).href)
const hash = text => createHash('sha256').update(text).digest('hex').slice(0,12)
function read(path) {
  const file = join(root,path)
  if (!lstatSync(file).isFile() || existsSync(file+'.gz') || existsSync(file+'.br')) throw Error('Unexpected public entry '+path)
  return readFileSync(file,'utf8')
}
function once(html, pattern, replacement, label) {
  const parts=html.split(pattern)
  if(parts.length!==2) throw Error('Unexpected public source '+label+' matches '+(parts.length-1))
  return parts.join(replacement)
}
function answer(html, title, body) {
  const start='<summary>'+title+'<span aria-hidden="true"></span></summary><p>'
  const from=html.indexOf(start), end=html.indexOf('</p></details>',from)
  if (from<0||end<from||html.slice(from,end).includes('</details>')) throw Error('Unexpected FAQ '+title)
  const before=html.slice(from,end)
  return once(html,before,start+body,title)
}
const original=read('assets/main.js')
const previousRates=Object.fromEntries(Object.entries(plans).map(([key,plan])=>
  [key,{...plan,visualCredits:({solo:20,studio:50,agency:150})[key]}]))
const extras=credits=>JSON.stringify({month:MANAGER_EXTRA_MONTHLY_GEL,year:MANAGER_EXTRA_ANNUAL_GEL,credits})
let script=once(original,'const rates='+JSON.stringify(previousRates)+';', 'const rates='+JSON.stringify(plans)+';', 'rates')
script=once(script,'const extra='+extras(15)+';', 'const extra='+extras(MANAGER_EXTRA_CREDITS)+';', 'extra')
script=once(script,"included.textContent=custom?'':(plan.visualCredits+slots*extra.credits)+' გრაფიკული კრედიტი თვეში';",
  `const total=plan.visualCredits+slots*extra.credits;
      included.textContent=custom?'':amountText(total)+' კრედიტი თვეში';
      const example=q('#credit-example');
      example.hidden=custom;
      const videos=Math.floor(total*0.8/${VIDEO_10S_CREDITS});
      const pictures=(total-videos*${VIDEO_10S_CREDITS})/${IMAGE_CREDITS};
      example.textContent=custom?'':'მაგალითად, '+amountText(total)+' კრედიტი '+videos+' ათწამიან ვიდეოსა და '+amountText(pictures)+' ილუსტრაციას ეყოფა.';`,'allowance')
const updated={'assets/main.js':script}
for(const path of ['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html']) {
  updated[path]=once(read(path),'/assets/main.js?v='+hash(original),'/assets/main.js?v='+hash(script),path)
}
const postPolicy='ფასიანი პაკეტი პოსტების რაოდენობას არ ზღუდავს. ყოველ კვირას თქვენი მიზნებისა და წინა შედეგების მიხედვით ვგეგმავთ, რომელ ქსელში რამდენი პოსტი გამოქვეყნდეს.'
const unitPrice=(CREDIT_UNIT_TETRI/100).toFixed(2).replace('.',',')
const rates=`1 ილუსტრაცია — ${IMAGE_CREDITS} კრედიტი · 10-წამიანი ვიდეო — ${VIDEO_10S_CREDITS} კრედიტი`
const pilot='საპილოტე რეჟიმში გეგმის დამტკიცებით იწყება მასში მითითებული AI ვიდეოების შექმნა. კრედიტები მხოლოდ მზა ვიდეოზე ჩამოგეჭრებათ. გამოქვეყნება ცალკე გადაწყვეტილებაა.'
const included=`<p id="included-credits">${plans.solo.visualCredits} კრედიტი თვეში</p>`
const videos=Math.floor(plans.solo.visualCredits*0.8/VIDEO_10S_CREDITS)
const images=(plans.solo.visualCredits-videos*VIDEO_10S_CREDITS)/IMAGE_CREDITS
let social=once(updated['social/index.html'],'<p id="included-credits">20 გრაფიკული კრედიტი თვეში</p>',
  included+`<p id="credit-example" aria-live="polite">მაგალითად, ${plans.solo.visualCredits} კრედიტი ${videos} ათწამიან ვიდეოსა და ${images} ილუსტრაციას ეყოფა.</p>`, 'included')
social=once(social,'<p>ფასიან პაკეტებში შედის კვირის დაგეგმვა, პოსტების მომზადება, თქვენი ნებართვით გამოქვეყნება და შედეგების ანალიზი.</p>',
  `<p>გუნდი ამზადებს პოსტებს, თქვენი ნებართვით აქვეყნებს და შედეგებს აანალიზებს.</p><p id="post-frequency">${postPolicy}</p>
    <p id="credit-rates"><b>${rates}</b><br>დამატებითი კრედიტის ფასი — ${unitPrice} ₾. ${pilot}</p>`, 'paid offer')
social=answer(social,'რამდენ პოსტს მივიღებ კვირაში?',
  'ახალი პროდუქტის წარდგენას შეიძლება პოსტების მთელი სერია დასჭირდეს. სხვა კვირაში შეიძლება ორი პოსტიც საკმარისი აღმოჩნდეს. კვირის გეგმაში ნახავთ, რას ვთავაზობთ თქვენს აუდიტორიას თითოეულ ქსელში და რატომ. გეგმას თქვენ ამტკიცებთ. დამატებითი პოსტი პაკეტის ფასს არ ზრდის. კრედიტები ილუსტრაციებისა და ვიდეოების შექმნაზე იხარჯება.')
social=answer(social,'ვინ ამზადებს ფოტოებსა და ვიდეოს?',
  `შეგიძლიათ გამოიყენოთ თქვენი ფოტოები და ვიდეოები ან გუნდს სთხოვოთ ახალი მასალის შექმნა. საკუთარი ფაილების ატვირთვასა და გამოქვეყნებაზე კრედიტები არ იხარჯება. ადგილზე გადაღება პაკეტში არ შედის. ${pilot}`)
const creditFaq='<details><summary>როგორ იხარჯება კრედიტები?<span aria-hidden="true"></span></summary><p>'+
  `ერთი ილუსტრაციის შექმნა ${IMAGE_CREDITS} კრედიტი ღირს, 10-წამიანი ვიდეოს შექმნა — ${VIDEO_10S_CREDITS} კრედიტი. ${pilot} ერთი გამოწერის ყველა ბრენდს საერთო ბალანსი აქვს. პაკეტში ჩართული კრედიტები ყოველთვიურად ახლდება და არ გროვდება. ცალკე შეძენილი კრედიტები ინახება. დამატებითი კრედიტი ${unitPrice} ₾ ღირს.</p></details>`
const seat='<details><summary>როგორ დავამატო მეოთხე ბრენდი?'
social=once(social,seat,creditFaq+seat,'credit FAQ')
social=once(social,'15 გრაფიკულ კრედიტს ყოველთვიურად',MANAGER_EXTRA_CREDITS+' კრედიტს ყოველთვიურად','extra credits')
updated['social/index.html']=social
for (const key of ['terms','refunds']) {
  const file=key+'/index.html'
  for (const [index,section] of pages[key].sections.entries()) {
    const old=prior[key].sections[index]
    if(JSON.stringify(old)===JSON.stringify(section)) continue
    const html=([title,...lines])=>'<section id="part-'+(index+1)+'"><h2>'+title+'</h2>'+lines.map(p=>'<p>'+p+'</p>').join('')+'</section>'
    updated[file]=once(updated[file],html(old),html(section),file+' #'+(index+1))
  }
}
for (const [path,content] of Object.entries(updated)) {
  const clean=content.replaceAll('ცალკე შეძენილი გრაფიკული კრედიტები','ცალკე შეძენილი კრედიტები')
  if (/გრაფიკულ\S*\s+კრედიტ/u.test(clean)) throw Error('Obsolete credit name '+path)
  writeFileSync(join(root,path),clean)
}
