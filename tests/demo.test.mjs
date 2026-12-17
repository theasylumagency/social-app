import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { runInNewContext } from "node:vm"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { render } from "../scripts/demo/render.mjs"

const id = "G-0123456789", origin = "https://demo.unda.pro"
const active = render(id)
const script = active.match(/<script>([\s\S]+?)<\/script>/)[1]
function page(host=origin){
  const controls = Object.fromEntries(["accept","decline","sample","stop","state","choice"].map(name=>[name,{hidden:["sample","stop"].includes(name)}]))
  const loads=[], redirects=[], changed=[]
  const window={}
  const document={
    getElementById:n=>controls[n],
    createElement:n=>{assert.equal(n,"script");return {}},
    head:{appendChild:s=>loads.push(s)},
    get cookie(){return "other=x; undademo_ga=y; _ga=z; undademo_ga_0123456789=q"},
    set cookie(v){changed.push(v)}
  }
  runInNewContext(script,{window,document,location:{origin:host,replace:url=>redirects.push(url)}},{timeout:500})
  return {controls, window, loads, redirects, changed, calls:()=>Array.from(window.dataLayer ?? [], args=>Array.from(args))}
}
test("initial build is static, unindexed, and has no Analytics identifier, tag or controls",()=>{
  const preview=render()
  assert.doesNotMatch(preview,/@@|<script|<button|googletagmanager|google-analytics|G-[A-Z0-9]{10}/)
  assert.match(preview,/noindex,nofollow/)
  assert.match(preview,/Analytics is off/)
})
test("deployment rejects malformed or injected IDs and binds styles and scripts to content hashes",()=>{
  for (const bad of ["","G-12","G-0123456789\n","G-0123456789'","G-<badvalue>","G-012345678X1",null,"G-012345678x"]) assert.throws(()=>render(bad))
  assert.doesNotMatch(active,/@@|unsafe-inline|unsafe-eval|<script src=/)
  for(const html of [render(),active]){
    for (const [, , body] of html.matchAll(/<(script|style)>([\s\S]+?)<\/\1>/g)){
      assert.ok(html.includes("'sha256-"+createHash("sha256").update(body).digest("base64")+"'"))
    }
  }
  assert.deepEqual([...script.matchAll(/gtag\('config', '(G-[A-Z0-9]{10})',/g)].map(m=>m[1]),[id])
})
test("no third-party call before permission, on decline, or on another host",()=>{
  const p=page()
  assert.equal(p.loads.length,0)
  assert.deepEqual(p.calls(),[])
  assert.equal(p.changed.length,0)
  p.controls.decline.onclick()
  p.controls.sample.onclick()
  p.controls.accept.onclick()
  assert.equal(p.loads.length,0)
  assert.deepEqual(p.calls(),[])
  const foreign=page("https://unda.pro")
  foreign.controls.accept.onclick()
  assert.equal(foreign.loads.length,0)
  assert.deepEqual(foreign.calls(),[])
})
test("acceptance requests one page view, a sample action is opt-in, ads are off",()=>{
  const p=page()
  p.controls.accept.onclick()
  p.controls.accept.onclick()
  assert.equal(p.loads.length,1)
  assert.equal(p.loads[0].src,"https://www.googletagmanager.com/gtag/js?id="+id)
  p.controls.sample.onclick()
  assert.equal(p.calls().some(c=>c[0]==='event'),false)
  p.loads[0].onload()
  p.loads[0].onload()
  const [consent,,config,view]=p.calls()
  assert.equal(consent[2].ad_storage,'denied')
  assert.equal(consent[2].ad_user_data,'denied')
  assert.equal(consent[2].ad_personalization,'denied')
  assert.equal(config[1],id)
  assert.equal(config[2].cookie_domain,'none')
  assert.equal(config[2].cookie_expires,0)
  assert.equal(config[2].send_page_view,false)
  assert.equal(config[2].allow_google_signals,false)
  assert.equal(config[2].page_location,origin+'/')
  assert.equal(view[1],'page_view')
  assert.equal(view[2].send_to,id)
  p.controls.sample.onclick()
  p.controls.sample.onclick()
  assert.deepEqual(p.calls().filter(c=>c[0]==='event').map(c=>c[1]),['page_view','generate_lead'])
  assert.equal(p.calls().at(-1)[2].demo_only,true)
})
test("withdrawal blocks further events even when the remote script loads late, clears demo cookies only",()=>{
  for(const late of [true,false]){
    const p=page()
    p.controls.accept.onclick()
    if(!late) p.loads[0].onload()
    const n=p.calls().length
    p.controls.stop.onclick()
    if(late) p.loads[0].onload()
    p.controls.sample.onclick()
    assert.equal(p.window['ga-disable-'+id],true)
    assert.equal(p.calls().length,n)
    assert.deepEqual(p.redirects,[origin+'/'])
    assert.equal(p.changed.length,2)
    assert.ok(p.changed.every(c=>c.startsWith('undademo_ga')&&c.includes('Max-Age=0')))
  }
})
test("failed tag load does not display success or send data",()=>{
  const p=page()
  p.controls.accept.onclick()
  p.loads[0].onerror()
  assert.match(p.controls.state.textContent,/could not be loaded/)
  assert.equal(p.controls.sample.hidden,true)
  assert.equal(p.calls().some(c=>c[0]==='event'),false)
})
test("CLI emits new files only",()=>{
  const dir=mkdtempSync(join(tmpdir(),"unda-demo-"))
  try {
    const file=join(dir,"index.html")
    const write=(...args)=>spawnSync(process.execPath,["scripts/demo/render.mjs",file,...args])
    assert.equal(write("bad").status,1)
    assert.equal(write().status,0)
    assert.equal(write(id).status,1)
    assert.equal(readFileSync(file,"utf8"),render())
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test("data use links precede the opt-in without requiring Google scripts",()=>{
  const panel=active.split('<section class="panel"')[1].split('</section>')[0]
  const controls=panel.indexOf('<button id="accept"')
  assert.ok(controls>0)
  for(const url of ['https://policies.google.com/technologies/partner-sites?hl=en','https://unda.pro/privacy#part-9']){
    const href=panel.indexOf('href="'+url+'"')
    assert.ok(href>=0 && href<controls)
  }
  assert.match(panel,/session cookies/)
  assert.doesNotMatch(panel,/<iframe|<img|<script/)
})
