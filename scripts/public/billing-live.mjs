// Run against the release runner's disposable copy of the five-page site.
// The calculator remains a preview. The authenticated cabinet quotes and
// confirms the order. No mode, gateway, discount or amount comes from here.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages, paymentNotice } from './policies.mjs'
import { SUBSCRIPTION_PLANS as plans } from '../../src/application/subscriptions/catalog.mjs'

const oldLink = 'https://app.unda.pro/sandbox/start?plan='
const newLink = 'https://app.unda.pro/login?next=%2Fcabinet%3Ftab%3Dsubscription%26plan%3D'
const oldNotice = 'Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრებათ. პერსონალური შეთავაზების საფასურს საქართველოს ბანკის გვერდზე ერთჯერადად იხდით. ასეთი გადახდა გამოწერის ავტომატურ განახლებას არ რთავს.'
const preview = 'კაბინეტში შესვლა უფასოა. გადახდამდე ნახავთ საბოლოო თანხას. პაკეტი ავტომატურად არ განახლდება.'
const answer = 'შედით დადასტურებული ანგარიშით. კაბინეტში გადაამოწმეთ პაკეტი, ვადა და საბოლოო თანხა. ღილაკით „გადახდა“ გადახვალთ საქართველოს ბანკის გვერდზე, სადაც გადახდას დაადასტურებთ. თანხა ერთჯერადად ჩამოგეჭრებათ. პაკეტს მას შემდეგ გავააქტიურებთ, რაც ჩვენი სერვერი ბანკთან გადაამოწმებს გადახდას. პაკეტი ავტომატურად არ განახლდება. პოსტების გამოსაქვეყნებლად თქვენი ნებართვა გვჭირდება.'
const digest = data => createHash('sha256').update(data).digest('hex')
const asset = (path, data) => '/'+path+'?v='+digest(data).slice(0,12)
const analytics = readFileSync(new URL('../../public/unda-analytics.js',import.meta.url),'utf8')
const previousAnalytics = 'd063d4c3cf437bd2405c0bf0b94c88351682600c4c9373ef3bd6ebe3c5d44342'

function ensure(ok, label) {
  if (!ok) throw Error('Unexpected public billing source '+label)
}

function replaceOnce(source, before, after, label) {
  const pieces = source.split(before)
  ensure(pieces.length===2, label)
  return pieces.join(after)
}

function social(html, live) {
  const changes = [
    ['კაბინეტში შესვლა უფასოა. Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრებათ.',preview],
    ['რას ნიშნავს სატესტო გადახდა?','როგორ გადავიხადო პაკეტის საფასური?'],
    [oldNotice+' სოციალური ანგარიშის დაკავშირება რეალურია. სატესტო გადახდა გამოქვეყნებას არ იწყებს.',answer],
    ['სატესტო გადახდა საიტის შექმნას ან გამოქვეყნებას ავტომატურად არ იწყებს.', 'საიტის მოსამზადებლად კაბინეტიდან გამოგვიგზავნეთ მოთხოვნა. გამოქვეყნებამდე თქვენს თანხმობას დაველოდებით.'],
    ['დადასტურებამდე ორივე თანხას ნახავთ — რამდენია გადასახდელი ახლა და რამდენი იქნება შემდეგი პერიოდის საფასური.', 'გადახდამდე კაბინეტში ნახავთ დარჩენილი დღეებისთვის გადასახდელ თანხას.'],
    ['თუ ეს ადგილი აღარ გჭირდებათ, კაბინეტში, „გამოწერის“ განყოფილებაში, ცალკე გააუქმეთ. ფასი მომდევნო საანგარიშო პერიოდიდან შემცირდება. თუ მანამდე ისევ დაგჭირდათ გაუქმებისთვის მონიშნული ადგილი, ჯერ გააუქმეთ შემცირების მოთხოვნა.', 'არქივში გადატანა მიმდინარე პერიოდის ფასს არ ცვლის. შემდეგი პერიოდისთვის შეგიძლიათ ნაკლები ადგილი აირჩიოთ. აქტიური ბრენდები ახალ ლიმიტში უნდა ჩაეტიოს.']
  ]
  for (const [i,[prior,next]] of changes.entries())
    html = replaceOnce(html, live ? next : prior, next, 'social copy '+i)
  // The JS calculator overrides this initial Single link on every selection.
  const anchor = href => '<a class="btn darkbtn" id="checkout" href="'+href+'">'
  const initial = anchor('https://app.unda.pro/')
  const destination = anchor(newLink+'solo%26period%3Dmonth')
  ensure(html.split('id="checkout"').length===2, 'checkout anchor')
  return replaceOnce(html,live ? destination : initial,destination,'checkout anchor')
}

function policy(html, key, previous, live) {
  const target = pages[key]
  const original = live ? target : previous?.[key]
  ensure(original?.sections.length===target.sections.length, key+' sections')
  const banner = value => '<p class="live-note">'+value+'</p>'
  html = replaceOnce(html,banner(live ? paymentNotice : oldNotice),banner(paymentNotice),key+' notice')
  for (const [index,parts] of target.sections.entries()) {
    const id = 'part-'+(index+1)
    const section = ([title,...lines]) => '<section id="'+id+'"><h2>'+title+'</h2>'+
      lines.map(line=>'<p>'+line+'</p>').join('')+'</section>'
    const prior = original.sections[index]
    const link = title => '<a href="#'+id+'">'+title+'</a>'
    html = replaceOnce(html,link(prior[0]),link(parts[0]),key+' navigation '+id)
    ensure(html.split('id="'+id+'"').length===2,key+' anchor '+id)
    html = replaceOnce(html, section(prior),section(parts),key+' '+id)
  }
  // The December refund page had its original publication date in the template.
  const date = original.updated ?? (key==='refunds' ? 'განახლებულია 2026 წლის 12 დეკემბერს.' : null)
  return replaceOnce(html,'<br>'+date+'</p>','<br>'+target.updated+'</p>',key+' date')
}

export function stageBilling(root, previous, check=false) {
  for (const name of ['.','assets','social','terms','privacy','refunds'])
    ensure(lstatSync(join(root,name)).isDirectory(),name)
  function read(name) {
    const file = join(root,name), stat = lstatSync(file)
    ensure(stat.isFile() && stat.nlink===1 && !['.br','.gz'].some(ext=>lstatSync(file+ext,{throwIfNoEntry:false})),name)
    return readFileSync(file,'utf8')
  }
  const main = 'assets/main.js', tracker = 'unda-analytics.js'
  const source = read(main), priorAnalytics = read(tracker)
  const live = source.includes(newLink)
  ensure(!check || live,'not staged')
  ensure(source.includes('const rates='+JSON.stringify(plans)+';'),'catalog')
  ensure(priorAnalytics===analytics || (!live && digest(priorAnalytics)===previousAnalytics),'analytics revision')
  const assignment = prefix => "checkout.href='"+prefix+"'+code+'&period='+period+(slots?'&extra='+slots:'');"
  const next=assignment(newLink).replace('&period=','%26period%3D').replace('&extra=','%26extra%3D')
  const js = replaceOnce(source,live ? next : assignment(oldLink),next,'plan selection')
  ensure(!js.includes('/sandbox/start') && js.split(newLink).length===2,'checkout routes')
  const changes = new Map()
  if (source!==js) changes.set(main,js)
  if (priorAnalytics!==analytics) changes.set(tracker,analytics)
  for (const page of ['','social','terms','privacy','refunds']) {
    const file = page ? page+'/index.html' : 'index.html'
    const old = read(file)
    let html = replaceOnce(old,asset(main,source),asset(main,js),file+' calculator')
    html = replaceOnce(html,asset(tracker,priorAnalytics),asset(tracker,analytics),file+' analytics')
    if (page==='social') html = social(html,live)
    if (page && page!=='social') html = policy(html,page,previous,live)
    ensure(!/Flitt|სატესტო (?:გადახდ|ბარათ)|გადახდა სატესტოა|\/sandbox\/start|test payment/i.test(html),file+' obsolete payment information')
    if (html!==old) changes.set(file,html)
  }
  ensure(!live || !changes.size,'inconsistent live assets')
  // No writes before all anchors, legal text and versioned assets match.
  if (!check) for (const [file,data] of changes) writeFileSync(join(root,file),data)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [,,root,flag] = process.argv
  ensure(root && (process.argv.length===3 || (process.argv.length===4 && flag==='--check')), 'expected a staging root and optional --check')
  const previous = process.env.PREVIOUS_POLICIES
  const prior = !flag && previous && isAbsolute(previous)
    ? (await import(pathToFileURL(previous).href)).pages : undefined
  stageBilling(root,prior,!!flag)
  console.log(flag ? 'PUBLIC_BILLING_OK' : 'PUBLIC_BILLING_STAGED')
}
