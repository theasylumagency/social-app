// Update only the approved wording on an already-staged copy of the credit release.
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages } from './policies.mjs'

const [, , root, previous] = process.argv
const { pages: prior } = await import(pathToFileURL(previous).href)
function update(name,before,after,count=1) {
  const path=join(root,name,'index.html')
  if(!lstatSync(path).isFile()||existsSync(path+'.gz')||existsSync(path+'.br')) throw Error('Unexpected file '+name)
  const parts=readFileSync(path,'utf8').split(before)
  if(parts.length!==count+1) throw Error('Unexpected original '+name)
  writeFileSync(path,parts.join(after))
}
update('social','ვიდეოს შექმნა ჯერ მხოლოდ საპილოტე რეჟიმშია. ამ ეტაპზე ვიდეოსთვის კრედიტები არ ჩამოგეჭრებათ.','საპილოტე რეჟიმში გეგმის დამტკიცებით იწყება მასში მითითებული AI ვიდეოების შექმნა. კრედიტები მხოლოდ მზა ვიდეოზე ჩამოგეჭრებათ. გამოქვეყნება ცალკე გადაწყვეტილებაა.',3)
const i=prior.terms.sections[4].findIndex(line=>line.includes('ვიდეოსთვის კრედიტები არ ჩამოგეჭრებათ'))
if(i<1)throw Error('Missing video terms')
update('terms','<p>'+prior.terms.sections[4][i]+'</p>','<p>'+pages.terms.sections[4][i]+'</p>')
