// Apply only to a disposable copy of the production site. No network access,
// inline scripts, new assets or new permissions. The release runner switches
// the checked directory together with the cabinet, or restores both.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { pages } from './policies.mjs'
import { SUBSCRIPTION_PLANS as plans, CREDIT_UNIT_TETRI, IMAGE_CREDITS, VIDEO_10S_CREDITS } from '../../src/application/subscriptions/catalog.mjs'

const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 12)
const price = (CREDIT_UNIT_TETRI / 100).toFixed(2).replace('.', ',')
const rate = '1 ილუსტრაცია — '+IMAGE_CREDITS+' კრედიტი · 10-წამიანი ვიდეო — '+VIDEO_10S_CREDITS+' კრედიტი'
const video = 'გეგმის დამტკიცების შემდეგ თითოეული ახალი AI ვიდეოსთვის აირჩიეთ ამ ბრენდის 1–3 გამოსახულება და ცალკე დაადასტურეთ ვიდეოს შექმნა.'
const confirm = 'კრედიტები მხოლოდ მზა ვიდეოზე ჩამოგეჭრებათ. გამოქვეყნებას თქვენი ნებართვა სჭირდება.'
const roles = [
  ['research', 'ზრდის სტრატეგი', 'არჩევს, ვის ვესაუბროთ და რისი გაგება სურს ამ ადამიანს.'],
  ['week', 'კვირის რედაქტორი', 'თქვენი მიზნის, შენიშვნებისა და წინა შედეგების მიხედვით გუნდს დავალებებს აძლევს.'],
  ['idea', 'კრეატიული დირექტორი', 'არჩევს ახალ თუ ადრე გადადებულ იდეებს და არხების სპეციალისტებთან ერთად ავითარებს.'],
  ['author', 'Instagram-ის სპეციალისტი', 'ირჩევს ფორმატს, წერს პოსტს და ილუსტრატორთან, ფოტოგრაფთან ან ვიდეოგუნდთან მუშაობს.'],
  ['editor', 'პასუხისმგებელი რედაქტორი', 'ამოწმებს, რომ პოსტში მხოლოდ დასაბუთებული ინფორმაცია დარჩეს.'],
  ['owner', 'თქვენ', 'შეგიძლიათ მოითხოვოთ ცვლილება, დაადასტუროთ პოსტი ან გამოტოვოთ ის.'],
]
const answers = [
  ['რა დაგჭირდებათ ჩემგან დასაწყისში?', 'შეგიძლიათ საიტის მისამართით ან საქმიანობის მოკლე აღწერით დაიწყოთ. თუ ფოტოები და დოკუმენტებიც გაქვთ, ბრენდის მასალების ანალიტიკოსი მათაც შეისწავლის. დავაზუსტებთ, რა ვიცით თქვენი საქმიანობის შესახებ და რა გვჭირდება თქვენგან გადასამოწმებლად. სტრატეგიულ დირექტორთან ერთად განსაზღვრავთ მიზანს. სოციალური გვერდების დაკავშირება გამოქვეყნებისთვის დაგჭირდებათ.'],
  ['რამდენ პოსტს მივიღებ კვირაში?', 'ერთი კვირა შეიძლება ორი პოსტით შემოვიფარგლოთ, ახალი პროდუქტის წარდგენას კი მთელი სერია დასჭირდეს. გეგმა აჩვენებს, რას ვთავაზობთ თითოეული ქსელის აუდიტორიას და რატომ. პოსტების რაოდენობა პაკეტის ფასს არ ცვლის. კრედიტები ახალი გამოსახულებებისა და ვიდეოების გენერაციაზე იხარჯება.'],
  ['შეიძლება პოსტი ჩემი თანხმობის გარეშე გამოქვეყნდეს?', 'არა. შეგიძლიათ თითოეული პოსტი ცალკე დაამტკიცოთ. ავტომატურად გამოქვეყნება მხოლოდ თქვენი წინასწარი ნებართვის ფარგლებშია შესაძლებელი. თუ კონკრეტული პოსტი თქვენს გადაწყვეტილებას მოითხოვს, ის დადასტურებას დაელოდება. დანარჩენი დამტკიცებული პოსტები გეგმის მიხედვით გამოქვეყნდება.'],
  ['რომელ სოციალურ ქსელებზე მუშაობს გუნდი?', 'პაკეტში შედის Facebook-ის გვერდი, Instagram-ის პროფესიული ანგარიში და LinkedIn-ის პირადი პროფილი ან კომპანიის გვერდი. თითოეულს თავისი სპეციალისტი ჰყავს. ისინი დამოუკიდებლად არჩევენ თემასა და ფორმატს. ერთი რილსი შეიძლება Facebook-საც მოუხდეს და Instagram-საც. ასეთ შემთხვევაში მას ორივე არხზე თქვენი ნებართვით გამოვიყენებთ.'],
  ['ვინ ამზადებს ფოტოებსა და ვიდეოს?', 'შეგიძლიათ საკუთარი ფოტოები და ვიდეოები გამოიყენოთ. მათ ატვირთვასა და გამოქვეყნებაზე კრედიტები არ იხარჯება. არხის სპეციალისტი ამოცანის მიხედვით ირჩევს AI ფოტოგრაფს, ილუსტრატორს ან ვიდეოგუნდს. ვიდეოს იდეაზე სცენარისტთან ერთად მუშაობს. თუ რეალური გამოცდის ჩვენება გვინდა, მის ამსახველ კადრებს გთხოვთ. ადგილზე გადაღება პაკეტში არ შედის.'],
  ['როგორ იხარჯება კრედიტები?', 'ერთი ახალი AI გამოსახულება '+IMAGE_CREDITS+' კრედიტი ღირს, 10-წამიანი AI ვიდეო — '+VIDEO_10S_CREDITS+' კრედიტი. ერთსა და იმავე ფაილს რამდენიმე არხზე დამატებითი კრედიტის გარეშე გამოიყენებთ. ხელახლა გენერაცია ახალი შეკვეთაა. ერთი გამოწერის ყველა ბრენდს საერთო ბალანსი აქვს. თვიური კრედიტები არ გროვდება, ცალკე შეძენილი კი ინახება. დამატებითი კრედიტის ფასი '+price+' ₾-ია.'],
]
const added = [
  ['როგორ გავითვალისწინებთ თქვენს შენიშვნას?', 'თუ Instagram-ზე მეტი ვიდეო გსურთ, უთხარით ეს გუნდს. კვირის რედაქტორი დავალებას Instagram-ის სპეციალისტს მისცემს და შეცვლილ გეგმას გადაამოწმებს. თუ მითითება ყველა პოსტს ეხება, თითოეულს ცალ-ცალკე შეამოწმებს.'],
  ['როგორ იწყება ვიდეოს შექმნა?', video+' ეს შეიძლება იყოს, მაგალითად, თქვენი ნივთის ორი ხედი. არჩეულ გამოსახულებებსა და ვიდეოს დავალებას Google-ს გადავცემთ. მომზადების დაწყებისას კრედიტებს ვჯავშნით. თუ ვიდეო ვერ მომზადდა, ჯავშანს მოვხსნით. '+confirm],
  ['რატომ შეიძლება ვიდეოს შექმნა გადაიდოს?', 'წინასწარ ვითვლით, რამდენი გამოსახულება დაგჭირდებათ ბალანსის განახლებამდე, მათ შორის ვიდეოს შესაძლო ჩანაცვლებისთვისაც. თუ გაქვთ 60 კრედიტი და გამოსახულებებისთვის 50 გჭირდებათ, ახალი ვიდეოს შემდეგ მხოლოდ '+(60-VIDEO_10S_CREDITS)+' დაგრჩებოდათ. ამიტომ ვიდეოს გადავდებთ და შეგატყობინებთ.'],
]

function ensure(ok, label) {
  if (!ok) throw Error('Unexpected public source: '+label)
}
function once(text, before, after, context) {
  const parts = text.split(before)
  ensure(parts.length === 2, context)
  return parts.join(after)
}

// Only replace the selected source ranges. Keep cookies, analytics,
// checkout logic and the ceramic workshop demo handlers byte-for-byte.
function editHTML(source, run) {
  const dom = new JSDOM(source, { includeNodeLocations:true })
  try {
    const doc = dom.window.document
    const one = selector => {
      const all = doc.querySelectorAll(selector)
      ensure(all.length === 1, selector)
      return all[0]
    }
    const changes = []
    const inside = (node, value) => {
      const target = typeof node === 'string' ? one(node) : node
      const tag = dom.nodeLocation(target)
      ensure(tag?.startTag && tag.endTag, 'element location')
      changes.push([tag.startTag.endOffset, tag.endTag.startOffset, value])
    }
    const replaceNode = (node, value) => {
      const loc = dom.nodeLocation(node)
      ensure(loc?.endTag,'FAQ location')
      changes.push([loc.startOffset,loc.endOffset,value])
    }
    const insertBefore = (node, value) => {
      const loc = dom.nodeLocation(node)
      ensure(loc?.startTag,'FAQ location')
      changes.push([loc.startOffset,loc.startOffset,value])
    }
    run({one, inside, doc, replaceNode, insertBefore})
    let next = source.length
    for (const [start,end,html] of changes.sort((a,b)=>b[0]-a[0])) {
      ensure(start <= end && end <= next, 'overlapping replacements')
      source = source.slice(0,start)+html+source.slice(end)
      next = start
    }
    return source
  } finally { dom.window.close() }
}

export function updateSocial(source) {
  const total = plans.solo.visualCredits
  const count = Math.floor(total * .8 / VIDEO_10S_CREDITS)
  const pictures = (total - count * VIDEO_10S_CREDITS) / IMAGE_CREDITS
  return editHTML(source, ({one, inside, doc, replaceNode, insertBefore}) => {
    ensure(one('#team-title').textContent.includes('ოთხი აზრი') || one('#team-title').textContent.includes('ვინ რას ცვლის'), 'team version')
    inside('#team-title', 'ვინ რას ცვლის <span>პოსტში?</span>')
    inside('#team .section-heading p','„თიხას“ მფლობელს სურს, მყიდველმა შეკვეთამდე იცოდეს, რატომ განსხვავდება ორი ჭიქა. აირჩიეთ AI გუნდის წევრი და ნახეთ, რა წვლილი შეიტანა მან Instagram-ის პოსტში.')
    inside('#team .team-roles', roles.map(([key,name,body])=>
      '<button type="button" aria-pressed="false" data-role="'+key+'"><strong>'+name+'</strong><span>'+body+'</span></button>').join('\n      '))
    inside('#team .team-kind', '<span data-trace="week">კვირის ამოცანა · ვაჩვენოთ, როგორ აძლევს ოსტატი ჭიქას ფორმას.</span>')
    inside('#team .team-sketch figcaption', 'ორი ჭიქა გვერდიგვერდ დავდგათ. სხვაობა მაშინვე გამოჩნდება.')
    inside('#team .team-note', 'Facebook-ისა და LinkedIn-ის სპეციალისტები ამავე თემაზე თავიანთი აუდიტორიისთვის შესაფერის გზას ირჩევენ. „თიხა“ გამოგონილი სახელოსნოა.')
    inside('#credit-rates','<b>'+rate+'</b><br>დამატებითი კრედიტის ფასი — '+price+' ₾. ვიდეოს გენერაცია საპილოტე რეჟიმშია. '+video+' '+confirm)
    inside('#credit-example','მაგალითად, '+total+' კრედიტი '+count+' ათწამიან ვიდეოსა და '+pictures+' ილუსტრაციას ეყოფა.')
    const demo = Array.from(doc.querySelectorAll('#week p')).filter(p=>p.textContent.includes('„თიხა“ გამოგონილი სახელოსნოა.'))
    ensure(demo.length === 1, 'sample week')
    inside(demo[0],'„თიხა“ გამოგონილი სახელოსნოა. ნახეთ, როგორ გადაიქცა მყიდველის კითხვა Instagram-ის პოსტად. შეცვალეთ ტექსტი ან დაადასტურეთ. თქვენს გვერდზე არაფერი გამოქვეყნდება.')
    const questions = [...one('#faq').querySelectorAll('details')]
    for (const [name,body] of answers) {
      const matches = questions.filter(el=>el.querySelector('summary')?.textContent.trim() === name)
      ensure(matches.length === 1 && matches[0].querySelectorAll('p').length === 1, name)
      inside(matches[0].querySelector('p'),body)
    }
    const previous = questions.filter(el=>el.hasAttribute('data-team28'))
    const anchor = questions.filter(el=>el.querySelector('summary')?.textContent.trim()==='როგორ დავამატო მეოთხე ბრენდი?')
    ensure(anchor.length===1 && (previous.length===0 || previous.length===added.length),'added answers')
    const markup = added.map(([name,body])=>'<details data-team28><summary>'+name+'<span aria-hidden="true"></span></summary><p>'+body+'</p></details>')
    if (previous.length) previous.forEach((node,i)=>replaceNode(node,markup[i]))
    else insertBefore(anchor[0],markup.join(''))
  })
}

function policies(source, key, previous) {
  const target = pages[key], prior = previous[key]
  const section = (data,i) => {
    const [title,...lines] = data.sections[i]
    return '<section id="part-'+(i+1)+'"><h2>'+title+'</h2>'+lines.map(p=>'<p>'+p+'</p>').join('')+'</section>'
  }
  ensure(target.sections.length===prior.sections.length, key+' structure')
  for (const [i] of target.sections.entries()) {
    const next = section(target,i)
    if (!source.includes(next)) source = once(source,section(prior,i),next,key+' #'+(i+1))
    ensure(source.split(next).length===2,key+' #'+(i+1))
  }
  return source.includes(target.updated) ? source : once(source,prior.updated,target.updated,key+' date')
}

export function stage(root, previous) {
  const read = name => {
    const path = join(root,name), stat = lstatSync(path)
    ensure(stat.isFile() && stat.nlink===1 && !existsSync(path+'.gz') && !existsSync(path+'.br'), name)
    return readFileSync(path,'utf8')
  }
  for (const folder of [root,...['assets','social','terms','refunds','privacy'].map(f=>join(root,f))])
    ensure(lstatSync(folder).isDirectory(),folder)
  const original = read('assets/main.js')
  ensure(original.includes('const rates='+JSON.stringify(plans)+';'), 'plan catalog')
  const source = original.match(/const videos=Math\.floor\(total\*0\.8\/(20|30)\);/)
  ensure(source,'credit calculator')
  const old = source[1]
  let js=once(original,source[0],'const videos=Math.floor(total*0.8/'+VIDEO_10S_CREDITS+');','videos')
  js=once(js,'const pictures=(total-videos*'+old+')/'+IMAGE_CREDITS+';',
    'const pictures=(total-videos*'+VIDEO_10S_CREDITS+')/'+IMAGE_CREDITS+';','pictures')
  const output = {'assets/main.js':js}
  for (const name of ['index.html','social/index.html','terms/index.html','privacy/index.html','refunds/index.html'])
    output[name] = once(read(name),'/assets/main.js?v='+hash(original),'/assets/main.js?v='+hash(js),name+' asset')
  let home = output['index.html']
  for (const [before,after] of [
    ['კვირის დასაწყისში იცით, რაზე ვწერთ, ვისთვის და რატომ ავირჩიეთ ეს თემა.', 'გუნდთან ერთად ადგენთ მიზანს. კვირის გეგმაში ხედავთ, ვის ვესაუბრებით თითოეულ ქსელში, რაზე და რატომ.'],
    ['ხედავთ ტექსტსა და ვიზუალს. შეგიძლიათ დაადასტუროთ, ცვლილება მოითხოვოთ ან პოსტი გამოტოვოთ.', 'ნახეთ ტექსტი და ვიზუალი. შეგიძლიათ დაამტკიცოთ პოსტი ან ცვლილება მოითხოვოთ, მაგალითად, მეტი ვიდეო Instagram-ზე.'],
    ['გუნდი დადასტურებულ პოსტებს აქვეყნებს. გიჩვენებთ შედეგებს და გთავაზობთ, რა შევცვალოთ შემდეგ კვირაში.', 'თქვენი ნებართვით ვაქვეყნებთ პოსტებს. ვაჯამებთ შედეგებს და გთავაზობთ, რა შევცვალოთ მომავალ კვირაში.'],
  ]) if (!home.includes(after)) home=once(home,before,after,'home')
  output['index.html']=home
  const social=output['social/index.html']=updateSocial(output['social/index.html'])
  ensure(social.split('<details data-team28>').length===added.length+1,'new FAQ entries')
  for (const name of ['assets/team.js','assets/team.css'])
    ensure(social.includes('/'+name+'?v='+hash(read(name))), name+' asset')
  for (const key of ['terms','privacy']) {
    const file=key+'/index.html'
    output[file]=policies(output[file],key,previous)
  }
  for (const [name,body] of Object.entries(output)) {
    ensure(!/გეგმის დამტკიცებით იწყება|ოთხივე როლს AI|10-წამიანი ვიდეო(?:ს შექმნა)? — 30 კრედიტი/.test(body), name+' old offer')
  }
  for (const [name,body] of Object.entries(output)) if (read(name)!==body) writeFileSync(join(root,name),body)
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [, , root, previous] = process.argv
  if(!root || !previous || process.argv.length!==4) throw Error('Expected a staged site and previous policies.mjs')
  stage(root,(await import(pathToFileURL(resolve(previous)).href)).pages)
  console.log('PUBLIC_TEAMS28_STAGED')
}
