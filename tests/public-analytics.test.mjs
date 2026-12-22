import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { stageAnalytics } from "../scripts/public/analytics.mjs"
import { pages } from "../scripts/public/policies.mjs"

const paths = ["index.html","social/index.html","privacy/index.html","terms/index.html","refunds/index.html"]
const read = (dir, file) => readFileSync(join(dir, file),"utf8")
const info = '<aside><div class="policy-nav"><a href="#part-9">Google</a><a href="#part-10">Requests</a></div></aside>'+
  '<section id="part-9">Google disclosure</section><section id="part-10">Requests</section>'+
  '<p class="policy-date">UNDA<br>განახლებულია 2026 წლის 20 დეკემბერს.</p>'
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "unda-site-"))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  for (const file of paths) {
    mkdirSync(join(dir,file,".."),{recursive:true})
    writeFileSync(join(dir,file),'<html><head><script defer src="/assets/main.js"></script></head><body>'+
      (file === "privacy/index.html" ? info : file) + '</body></html>')
  }
  return dir
}

test("all five pages load one shared script, with matching public and cabinet disclosures", t => {
  const dir = fixture(t)
  const js = "// opt-in"
  stageAnalytics(dir,js)
  const after = paths.map(path => read(dir,path))
  stageAnalytics(dir,js)
  assert.deepEqual(paths.map(path => read(dir,path)),after)
  assert.equal(read(dir,"unda-analytics.js"),js)
  for (const html of after) {
    assert.equal(html.split("unda-analytics.js").length,2)
    assert.match(html, /<script defer src="\/unda-analytics\.js\?v=[a-f0-9]{12}"><\/script>\s*<\/head>/)
    assert.ok(html.includes('/assets/main.js'))
  }
  const privacy = read(dir,"privacy/index.html")
  assert.ok(privacy.includes('id="part-9">Google disclosure'))
  assert.ok(privacy.includes('href="#part-11"'))
  assert.ok(privacy.includes('id="part-11"'))
  assert.ok(privacy.includes(pages.privacy.updated))
  for (const p of pages.privacy.sections[10]) assert.ok(privacy.includes(p))
  for (const item of ["180", "Google Analytics 4","Microsoft Clarity","Meta Pixel","Google Tag Manager","ქუქიების მართვა"])
    assert.ok(privacy.includes(item))
  stageAnalytics(dir,"// updated")
  assert.notEqual(read(dir,"index.html"),after[0])
  assert.equal(read(dir,"unda-analytics.js"),"// updated")
})

test("ambiguous scripts, later privacy dates and precompressed copies abort before writing", t => {
  for (const [path, from, to] of [
    ["social/index.html","main.js","unda-analytics.js"],
    ["privacy/index.html","20 დეკემბერს","26 დეკემბერს"],
    ["terms/index.html","</head>","</head></head>"],
    ["refunds/index.html","main.js","googletagmanager.com/gtm.js"],
    ["refunds/index.html.br", "", "stale"]
  ]) {
    const dir = fixture(t)
    writeFileSync(join(dir,path),from ? read(dir,path).replace(from,to) : to)
    const before = paths.map(name => read(dir,name))
    assert.throws(()=>stageAnalytics(dir,"// opt-in"))
    assert.equal(existsSync(join(dir,"unda-analytics.js")),false)
    assert.deepEqual(paths.map(name => read(dir,name)),before)
  }
})
