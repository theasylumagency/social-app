// Update only the approved wording on an already-staged copy of the credit release.
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages } from './policies.mjs'

const [, , root, previous] = process.argv
const { pages: prior } = await import(pathToFileURL(previous).href)
function update(name,before,after) {
  const path=join(root,name,'index.html')
  if(!lstatSync(path).isFile()||existsSync(path+'.gz')||existsSync(path+'.br')) throw Error('Unexpected file '+name)
  const parts=readFileSync(path,'utf8').split(before)
  if(parts.length!==2) throw Error('Unexpected original '+name)
  writeFileSync(path,parts.join(after))
}
const original='ფასიანი პაკეტი პოსტების რაოდენობას არ ზღუდავს. ყოველ კვირას თქვენი მიზნებისა და წინა შედეგების მიხედვით ვგეგმავთ, რომელ ქსელში რამდენი პოსტი გამოქვეყნდეს.'
const frequency='ყოველ კვირას თქვენი მიზნებისა და წინა შედეგების მიხედვით ვგეგმავთ, რომელ ქსელში რამდენი პოსტი გამოვაქვეყნოთ. ერთი პოსტი დაგჭირდებათ თუ მთელი სერია, პაკეტის ფასი უცვლელია.'
update('social','<p id="post-frequency">'+original+'</p>',
  '<p id="post-frequency">'+frequency+'</p>')
update('terms','<p>'+prior.terms.sections[3][1]+'</p>','<p>'+pages.terms.sections[3][1]+'</p>')
