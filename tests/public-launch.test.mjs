import assert from "node:assert/strict"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { runInContext } from "node:vm"
import { JSDOM } from "jsdom"
import { stagePublic } from "../scripts/public/launch.mjs"
import { pages } from "../scripts/public/policies.mjs"

const fixture = process.env.UNDA_LAUNCH_FIXTURE
const enabled = {skip: fixture ? false : "Set UNDA_LAUNCH_FIXTURE to the existing public release"}
const read = (root, path) => readFileSync(join(root, path),"utf8")
const js = readFileSync(new URL("../scripts/public/launch.js", import.meta.url),"utf8")
function stage(t) {
  const dir = mkdtempSync(join(tmpdir(), "unda-launch-"))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  cpSync(fixture,dir,{recursive:true})
  return dir
}

test("only a public website hostname is sent and an empty input is valid", t => {
  const dom = new JSDOM('<div id="launch-field" hidden><input id="launch-site"><p id="launch-error"></p></div><a href="https://app.unda.pro/research" id="launch-go"></a>', {url:"https://unda.pro/",runScripts:"outside-only"})
  t.after(() => dom.window.close())
  const { window } = dom
  const d = window.document
  runInContext(js, dom.getInternalVMContext())
  const input = d.querySelector("#launch-site")
  const link = d.querySelector("#launch-go")
  const enter = value => {
    input.value = value
    input.dispatchEvent(new window.Event("input"))
  }
  const base = "https://app.unda.pro/research"
  assert.equal(d.querySelector("#launch-field").hidden,false)
  assert.equal(link.href,base)
  for (const s of [" Example.ge ","http://Example.ge/","https://Example.ge/private?session=ignore#ignore","example.ge/shop?via=friend"]) {
    enter(s)
    assert.equal(link.href,base+"?website=example.ge")
  }
  for (const s of ["name@example.ge","https://user:pass@example.ge/", "localhost", "127.0.0.1", "https://[::1]", "javascript:alert(1)", "https://www.facebook.com/business","instagram.com/test", "http://bad.host:8000","//other.ge"]){
    enter(s)
    assert.equal(link.href,base)
    const click = new window.MouseEvent("click", {bubbles:true,cancelable:true})
    link.dispatchEvent(click)
    assert.equal(click.defaultPrevented,true)
    assert.equal(input.getAttribute("aria-invalid"), "true")
    assert.match(d.querySelector("#launch-error").textContent, /საჯარო/)
  }
  enter(" ")
  assert.equal(link.href,base)
  assert.equal(input.hasAttribute("aria-invalid"),false)
  assert.equal(d.querySelector("#launch-error").textContent,"")
  let activation = 0
  link.addEventListener("click", event => { assert.equal(event.defaultPrevented,false); activation++; event.preventDefault() })
  input.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Enter"}))
  assert.equal(activation,1)
})

test("current public directory upgrades idempotently and preserves purchased plan choices", enabled, t => {
  const root = stage(t)
  stagePublic(root)
  const changed = ["index.html","social/index.html","terms/index.html","privacy/index.html","refunds/index.html","assets/launch.css","assets/launch.js"]
  const first = changed.map(file=>read(root,file))
  stagePublic(root)
  assert.deepEqual(changed.map(file=>read(root,file)),first)
  for (const file of ["assets/main.js","assets/main.css","assets/offer.css","assets/sea.js"])
    assert.equal(read(root,file),read(fixture,file))
  for (const file of changed.slice(0,5)) {
    const html = read(root,file)
    assert.doesNotMatch(html, /7 დღეში ერთხელ|კიდევ ორ ბიზნესს|რეგისტრაციის გარეშე შეგიძლიათ|ჯერ არ დაუდასტურებია|სატესტო სიაში|დაკავშირებისას შეიძლება გაფრთხილება/)
    const {window} = new JSDOM(html)
    const before = new JSDOM(read(fixture,file))
    assert.equal(window.document.querySelector(".baseline").outerHTML,before.window.document.querySelector(".baseline").outerHTML)
    window.close()
    before.window.close()
  }
  for (const file of ["index.html","social/index.html"]) {
    const dom = new JSDOM(read(root,file), {url:"https://unda.pro/"+file,runScripts:"outside-only"})
    t.after(() => dom.window.close())
    const q = s => dom.window.document.querySelector(s)
    assert.ok(q('main a[href="#research"]'))
    assert.ok(q('#research a[href="https://app.unda.pro/register"]'))
    assert.equal(q("#launch-go").href,"https://app.unda.pro/research")
    assert.equal(q("#launch-site").required,false)
    assert.match(q("#research").textContent, /მიიღე უფასო კვლევა/)
    assert.match(q("#research").textContent, /ბარათი არ გჭირდება/)
    assert.ok(q('script[src^="/assets/launch.js?v="]'))
    assert.ok(q('link[href^="/assets/launch.css?v="]'))
    runInContext(read(root,"assets/main.js"),dom.getInternalVMContext())
    runInContext(read(root,"assets/launch.js"),dom.getInternalVMContext())
    assert.equal(q("#launch-field").hidden,false)
    if (file === "index.html") {
      assert.ok(q('.website-note a[href="/social/#website"]'))
      continue
    }
    assert.match(q("#pricing #free-plan").textContent,/0 ₾/)
    assert.match(q("#pricing #free-plan").textContent,/ერთი მზა პოსტი/)
    assert.equal(q("#free-plan a").href,"https://app.unda.pro/research")
    assert.match(q("#website").textContent,/ყველა ფასიან ტარიფში/)
    assert.match(q("#website").textContent,/Google-მა დაადასტურა/)
    for (const [plan,monthly] of [["solo",249],["studio",599],["agency",1590]]) {
      q('input[value="'+plan+'"]').click()
      for (const period of ["month","year"]) {
        q('input[value="'+period+'"]').click()
        assert.equal(q("#checkout").href,"https://app.unda.pro/sandbox/start?plan="+plan+"&period="+period)
        assert.equal(Number(q("#number").textContent.replace(/[^0-9]/g,"")),monthly*(period === "year"?10:1))
        assert.equal(q("#trial").hidden,false)
        assert.match(q("#trial").textContent,/თანხა არ ჩამოგეჭრებათ/)
      }
    }
    q('input[value="custom"]').click()
    assert.equal(q("#trial").hidden,true)
    assert.equal(q("#checkout").hasAttribute("href"),false)
    assert.match(q("#ask-plan").href,/^mailto:/)
  }
  for (const slug of ["terms","privacy","refunds"]) {
    const {window} = new JSDOM(read(root,slug+"/index.html"))
    const d = window.document
    for (const [i, [title,...copy]] of pages[slug].sections.entries()) {
      const section = d.querySelector("#part-"+(i+1))
      assert.equal(section.querySelector("h2").textContent,title)
      assert.deepEqual([...section.querySelectorAll("p")].map(p=>p.innerHTML), copy)
    }
    assert.ok(d.querySelector(".policy-date").textContent.endsWith(pages[slug].updated))
    window.close()
  }
})

test("unexpected original policy or stale compressed assets stop staging before any writes",enabled,t=>{
  const root = stage(t)
  const original = read(root,"terms/index.html")
  writeFileSync(join(root,"terms/index.html"),original.replace('id="part-2"','id="part-deleted"'))
  assert.throws(()=>stagePublic(root), /Unexpected section/)
  writeFileSync(join(root,"terms/index.html"),original)
  writeFileSync(join(root,"social/index.html.br"),"stale")
  assert.throws(()=>stagePublic(root), /Precompressed/)
  assert.equal(read(root,"index.html"),read(fixture,"index.html"))
  assert.equal(existsSync(join(root,"assets/launch.css")),false)
})
