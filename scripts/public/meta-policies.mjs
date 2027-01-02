// This runs on a private site copy. Check every original section before writing.
import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { pages, paymentNotice, privacyNotice } from "./policies.mjs"

const current = { pages, paymentNotice, privacyNotice }
const slugs = ["terms", "privacy", "refunds"]

function ensure(ok, label) {
  if (!ok) throw Error("Unexpected policy source " + label)
}

function replaceOne(html, before, after, label) {
  const parts = html.split(before)
  ensure(parts.length === 2, label)
  return parts.join(after)
}

const section = (id,[title,...lines]) => '<section id="'+id+'"><h2>'+title+'</h2>' +
  lines.map(text=>'<p>'+text+'</p>').join("") + '</section>'
const notice = (source,slug) => '<p class="live-note">' +
  (slug==="privacy" && source.privacyNotice || source.paymentNotice) + '</p>'

function transform(html, slug, source) {
  const target = pages[slug], old = source.pages[slug]
  ensure(old?.sections.length === target.sections.length, slug+" section count")
  ensure(old.title === target.title && old.intro === target.intro,slug+" heading")
  html = replaceOne(html, notice(source,slug), notice(current,slug), slug+" notice")
  ensure(html.split('<section id="part-').length === target.sections.length+1, slug+" sections")
  for (const [i,parts] of target.sections.entries()) {
    const id = "part-"+(i+1), before = old.sections[i]
    const nav = title => '<a href="#'+id+'">'+title+'</a>'
    ensure(html.split('id="'+id+'"').length === 2, slug+" anchor "+id)
    html = replaceOne(html, nav(before[0]), nav(parts[0]), slug+" navigation "+id)
    html = replaceOne(html, section(id,before), section(id,parts), slug+" text "+id)
  }
  return replaceOne(html, '<br>'+old.updated+'</p>', '<br>'+target.updated+'</p>', slug+" date")
}

export function stagePolicies(root, previous, check=false) {
  const changes = new Map()
  ensure(lstatSync(root).isDirectory(), "site")
  ensure(check || previous?.pages && previous.paymentNotice===paymentNotice,"baseline")
  for (const slug of slugs) {
    ensure(lstatSync(join(root,slug)).isDirectory(),slug)
    const file = join(root,slug,"index.html")
    const stat = lstatSync(file)
    ensure(stat.isFile() && stat.nlink===1 && ![".br",".gz"].some(ext=>lstatSync(file+ext,{throwIfNoEntry:false})),slug+" file")
    const html = readFileSync(file,"utf8")
    const staged = transform(html,slug,check ? current : previous)
    ensure(transform(staged,slug,current)===staged,slug+" postcondition")
    if (!check && html!==staged) changes.set(file,staged)
  }
  if (!check) {
    ensure(changes.size===slugs.length,"incomplete change set")
    for (const [file,data] of changes) writeFileSync(file,data)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [,,root,flag] = process.argv
  const check = flag==="--check"
  const old = process.env.PREVIOUS_POLICIES
  ensure(root && process.argv.length===(check ? 4 : 3),"expected staging directory and optional --check")
  ensure(check || old && isAbsolute(old),"previous policy module")
  stagePolicies(root,check ? undefined : await import(pathToFileURL(old).href),check)
  console.log(check ? "PUBLIC_META_OK" : "PUBLIC_META_STAGED")
}
