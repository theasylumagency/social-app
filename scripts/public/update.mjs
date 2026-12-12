import { readFileSync,writeFileSync,mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { pages,identity } from './policies.mjs'
const root=process.argv[2]
const original=(p,hash)=>{
  const s=readFileSync(join(root,p),'utf8')
  if(createHash('sha256').update(s).digest('hex')!==hash)throw Error('Changed public source: '+p)
  return s
}
const write=(p,s)=>writeFileSync(join(root,p),s)
const home=original('index.html','965aa64f607412ac70cbb2b44c8b0491c96dbb0b0d50fc872b71e0e10484ab6e')
const social=original('social/index.html','4ec3751bcfb5eb403cc423c68ec72ee85de9ea49e2744b66d17f5351a93d4a93')
const footer='<div class="policies"><a href="/terms">მომსახურების პირობები</a><a href="/privacy">კონფიდენციალურობა</a><a href="/refunds">გაუქმება და თანხის დაბრუნება</a></div>'
const trial=`<section class="try-free" id="research"><div class="shell">
<div><span>პირველი კვლევა უფასოა</span><h2>რას ამბობს თქვენი ვებსაიტი ბიზნესზე?</h2></div>
<div><p>შეისწავლეთ ერთი ბიზნესი 7 დღეში ერთხელ. ნახეთ, რა ჩანს საჯარო მთავარ გვერდზე და რა დარჩა დასაზუსტებელი.</p>
<p>ანგარიშის დადასტურებით კიდევ ორ ბიზნესს უფასოდ შეისწავლით. შედეგებს პირად კაბინეტში შეინახავთ. ბარათი არ გჭირდებათ.</p>
<div class="actions"><a class="btn darkbtn" href="https://app.unda.pro/research">კვლევის დაწყება ↗</a><a class="quiet" href="https://app.unda.pro/register">უფასო რეგისტრაცია ↗</a></div></div>
</div></section>`
function layout(s){
  return s.replaceAll('?v=flitt1','?v=cabinet1').replace('აპში შესვლა ↗','შესვლა ↗')
    .replace('<div class="baseline">',footer+'<div class="baseline">')
}
write('index.html',layout(home).replace('<section class="invitation">',trial+'<section class="invitation">'))
const question=(q,a)=>'<details><summary>'+q+'<span aria-hidden="true"></span></summary><p>'+a+'</p></details>'
const faq=question('რის გაკეთება შემიძლია გადახდამდე?','შეგიძლიათ დაათვალიეროთ კაბინეტი, შეინახოთ კვლევები და ნახოთ სამუშაო კვირის მაგალითი. უფასო ანგარიშისთვის ბარათი საჭირო არ არის.')+
  question('როგორ მოქმედებს თანხის დაბრუნების გარანტია?','პირველი რეალური გადახდიდან 30 კალენდარულ დღეში შეგიძლიათ მოითხოვოთ პირველი თვიური ან წლიური გამოწერის სრული თანხის დაბრუნება. ცალკე შეძენილი გრაფიკული კრედიტები გამონაკლისია. <a class="explain" href="/refunds">გაეცანით პირობებს ↗</a>')+
  question('რას ნიშნავს სატესტო გადახდა?','თანხა არ ჩამოგეჭრებათ. გადახდის დადასტურების შემდეგ შეგიძლიათ დაამატოთ თქვენი ბრენდი, შეინახოთ სამუშაო ჩანაწერები და სურვილის შემთხვევაში დააკავშიროთ Facebook გვერდი ან Instagram-ის პროფესიული ანგარიში. კავშირი რეალურია. პოსტები ავტომატურად არ გამოქვეყნდება.')
write('social/index.html',layout(social).replace('<section class="price"',trial+'<section class="price"')
  .replace('სატესტო გადახდა <span','კაბინეტში გაგრძელება <span')
  .replace('მხოლოდ სატესტო ბარათით. თანხა არ ჩამოგეჭრებათ.','გადახდა სატესტოა და სავალდებულო არ არის. თანხა არ ჩამოგეჭრებათ.')
  .replace('<div class="questions">','<div class="questions">'+faq)
  .replace('<section class="faq"',`<aside class="guarantee"><div class="shell"><h2>თანხის დაბრუნების 30-დღიანი გარანტია</h2><p>თუ პირველი გამოწერის გაუქმებას გადაწყვეტთ, პირველი რეალური გადახდიდან 30 დღის განმავლობაში შეგიძლიათ მისი სრული საფასური დაიბრუნოთ.</p><a class="explain" href="/refunds">გაუქმებისა და დაბრუნების წესები ↗</a></div></aside><section class="faq"`))
const base=layout(social)
for(const [slug,page] of Object.entries(pages)){
  const header=base.slice(0,base.indexOf('<main id="main">'))
    .replace(/<title>.*<\/title><meta name="description".*?>/,'<title>'+page.title+' — UNDA</title><meta name="description" content="'+page.intro+'">')
    .replace('href="https://unda.pro/social"','href="https://unda.pro/'+slug+'"')
    .replace('<link rel="preload" href="/assets/atelier.webp" as="image">','')
    .replace(' aria-current="page"','')
  const body=`<main id="main" class="shell policy"><div class="policy-head"><a href="/social/">UNDA Social</a><h1>${page.title}</h1><p>${page.intro}</p></div>
    <div class="policy-grid"><aside><div class="policy-nav"><strong>ამ გვერდზე</strong>${page.sections.map(([title],i)=>'<a href="#part-'+(i+1)+'">'+title+'</a>').join('')}</div></aside>
    <article><p class="live-note">ამჟამად გადახდა სატესტოა. რეალური თანხა არ ჩამოგეჭრებათ. ფასიანი გამოწერისა და თანხის დაბრუნების პირობები რეალური გადახდების ამოქმედებიდან გავრცელდება.</p>
    ${page.sections.map(([name,...paragraphs],i)=>'<section id="part-'+(i+1)+'"><h2>'+name+'</h2>'+paragraphs.map(p=>'<p>'+p+'</p>').join('')+'</section>').join('')}
    <p class="policy-date">${identity}<br>განახლებულია 2026 წლის 12 დეკემბერს.</p></article></div></main>`
  mkdirSync(join(root,slug),{recursive:true})
  write(slug+'/index.html',header+body+base.slice(base.indexOf('<footer class="foot">')))
}
write('assets/main.css',original('assets/main.css','809c4e0df2c67854ea919c203ce1df94468e8524cfc44af81e1abd502a2c1d33')+'\n'+readFileSync(new URL('public.css',import.meta.url),'utf8'))
