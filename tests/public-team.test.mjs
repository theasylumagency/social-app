import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { runInContext } from "node:vm"
import { JSDOM } from "jsdom"
import { addTeam, removeTeam, section, stageTeam } from "../scripts/public/team.mjs"

// Set to a copy of the public directory that is live now to test against it.
const fixture = process.env.UNDA_TEAM_FIXTURE
const client = readFileSync(new URL("../scripts/public/team.js", import.meta.url),"utf8")
const plain = '<!doctype html><html lang="ka"><head>\n</head><body><section class="week" id="week"></section>\n' +
  '<section class="try-free" id="research" aria-labelledby="launch-title"></section></body></html>'

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "unda-team-"))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  return dir
}

test("the section sits between the sample week and the free research", () => {
  const {window} = new JSDOM(addTeam(plain))
  assert.deepEqual([...window.document.querySelectorAll("body > section")].map(x => x.id),["week","team","research"])
  assert.ok(window.document.querySelector('link[href^="/assets/team.css?v="]'))
  assert.ok(window.document.querySelector('script[defer][src^="/assets/team.js?v="]'))
  window.close()
})

test("adding it again changes nothing and an older copy is replaced", () => {
  const html = addTeam(plain)
  assert.equal(addTeam(html),html)
  assert.equal(addTeam(html.replace("ერთი ხელმოწერა","ძველი სათაური")),html)
})

test("removing it returns the exact earlier page", () => {
  assert.equal(removeTeam(addTeam(plain)),plain)
  assert.equal(removeTeam(plain),plain)
})

test("an unexpected page is refused", () => {
  assert.throws(() => addTeam(plain.replace('id="research"','id="other"')),/section order|Missing/)
  assert.throws(() => addTeam(plain.replace('id="week"','id="other"')),/section order/)
  assert.throws(() => addTeam(plain.replace("</body>",'<div id="team"></div></body>')),/earlier team/)
})

test("the markup respects the public content policy and the sample week", () => {
  // default-src 'self' blocks inline styles and handlers. main.js counts every tab as a day.
  assert.doesNotMatch(section,/\sstyle=|<style|<script|\son[a-z]+=|role="tab/)
  const {window} = new JSDOM(section)
  const d = window.document
  const roles = [...d.querySelectorAll("[data-role]")].map(x => x.dataset.role)
  assert.equal(roles.length,5)
  assert.deepEqual(new Set([...d.querySelectorAll("[data-trace]")].map(x => x.dataset.trace)),new Set(roles))
  assert.match(d.body.textContent,/ოთხივე როლს AI ასრულებს/)
  assert.match(d.body.textContent,/„თიხა“ გამოგონილი სახელოსნოა/)
  assert.match(d.body.textContent,/კომენტარებს, პირად შეტყობინებებსა და რეკლამას თქვენი გუნდი მართავს/)
  window.close()
})

test("a role keeps its own marks and a second click restores the sheet", t => {
  const dom = new JSDOM(addTeam(plain),{url:"https://unda.pro/social/",runScripts:"outside-only"})
  t.after(() => dom.window.close())
  runInContext(client,dom.getInternalVMContext())
  const d = dom.window.document
  const dim = () => [...d.querySelectorAll(".dim")].map(x => x.dataset.trace)
  const button = name => d.querySelector('[data-role="' + name + '"]')
  assert.deepEqual(dim(),[])
  for (const name of ["research","idea","author","editor","owner"]) {
    button(name).click()
    assert.deepEqual([...d.querySelectorAll('[aria-pressed="true"]')],[button(name)])
    assert.equal(dim().includes(name),false)
    assert.equal(new Set(dim()).size,4)
    assert.equal(d.querySelector(".team-about").textContent,button(name).querySelector("span").textContent)
  }
  button("owner").click()
  assert.deepEqual(dim(),[])
  assert.equal(d.querySelector(".team-about").textContent,"")
  assert.equal(d.querySelector('[aria-pressed="true"]'),null)
})

test("staging writes only the Social page and its two assets", t => {
  const root = temporary(t)
  for (const dir of ["social","assets"]) mkdirSync(join(root,dir))
  writeFileSync(join(root,"social/index.html"),plain)
  writeFileSync(join(root,"index.html"),"home")
  stageTeam(root)
  assert.equal(readFileSync(join(root,"social/index.html"),"utf8"),addTeam(plain))
  assert.equal(readFileSync(join(root,"assets/team.js"),"utf8"),client)
  assert.equal(readFileSync(join(root,"index.html"),"utf8"),"home")
  stageTeam(root,true)
  assert.equal(readFileSync(join(root,"social/index.html"),"utf8"),plain)
  assert.deepEqual(readdirSync(join(root,"assets")),[])
  writeFileSync(join(root,"assets/team.css.gz"),"")
  assert.throws(() => stageTeam(root),/Precompressed/)
})

test("the live page keeps its sample week, research and prices", {skip: fixture ? false : "Set UNDA_TEAM_FIXTURE to the existing public release"}, t => {
  const root = temporary(t)
  cpSync(fixture,root,{recursive:true})
  stageTeam(root)
  const read = (dir, name) => readFileSync(join(dir,name),"utf8")
  const before = new JSDOM(read(fixture,"social/index.html"))
  const dom = new JSDOM(read(root,"social/index.html"),{url:"https://unda.pro/social/",runScripts:"outside-only"})
  t.after(() => { before.window.close(); dom.window.close() })
  const d = dom.window.document
  for (const id of ["week","research","website","pricing","faq"])
    assert.equal(d.getElementById(id).outerHTML,before.window.document.getElementById(id).outerHTML)
  runInContext(read(root,"assets/main.js"),dom.getInternalVMContext())
  runInContext(read(root,"assets/team.js"),dom.getInternalVMContext())
  d.querySelector('[data-role="editor"]').click()
  d.querySelector("#tab1").click()
  assert.deepEqual([...d.querySelectorAll(".day")].map(x => x.hidden),[true,false,true,true])
  assert.equal(d.querySelector('[data-role="editor"]').getAttribute("aria-pressed"),"true")
})
