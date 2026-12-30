"""Read only the eligibility and usage totals of the finished 2026-12-28 experiment."""
import importlib.util
import os
from pathlib import Path
import socket
import subprocess

os.environ["PATH"]="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if os.geteuid()!=0 or os.environ.get("SUDO_USER")!="ubuntu" or socket.gethostname().split(".")[0]!="unda-prod-01":
    raise SystemExit("wrong host")
spec=importlib.util.spec_from_file_location("weekly_release",Path(__file__).resolve().with_name("u55.py"))
u=importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
target=u.r.ROOT/"d5f04a3d153a"
if u.r.working(u.r.WEB)!=target: raise SystemExit("wrong release")
audit=r"""
const fs=require('fs')
const {preparationView}=require('./src/application/weekly-planning/preparation')
const {textReview}=require('./src/infrastructure/postgres/editor-signoff')
const {recheckKeys}=require('./src/infrastructure/postgres/editor-recheck')
const data=JSON.parse(fs.readFileSync('/var/lib/unda-weekly-experiment/state.json','utf8'))
if (data.stage!=='done' || data.site!=='rodo.ge'||data.week!=='2026-12-28')process.exit(1)
const {posts,week,ownerId,brandId}=data
const run={id:data.replayId,version:1,week,ownerId,brandId,payload:{review:data.weekly.review,plannedOn:data.plannedOn}}
const batch={runId:run.id,status:'ready',step:'ready',payload:posts}
const tasks=preparationView(run,posts,[])
const {summary}=textReview(run,batch,tasks,new Set())
const keys=recheckKeys(batch,summary)
const geo="აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ"
const line=s=>String(s).replace(/[ა-ჰ]/g,c=>"abgdevzTiklmnopJrstufqRySCcZwWxjh"[geo.indexOf(c)]).replace(/[^a-zA-Z0-9 ,./()?!_-]/g," ").replace(/ +/g," ").trim()
console.log("FOLLOWUP",keys.length,"RECEIPTS",summary.available,"HOLD",Object.keys(summary.holds).length)
for (const [i,p] of posts.outline.posts.entries()){
 const k="p"+(i+1), v=posts.copies[k].variants[0], cut=posts.editorial.scripts?.[k]
 const sync=cut?cut.script===v.script && JSON.stringify(cut.onScreenText)===JSON.stringify(v.onScreenText):null
 console.log(k,line(p.channels[0].channel),p.dayOffset,line(p.format),line(summary.holds[k]??"ok"),"sync",sync,"blockers",posts.review.issues.filter(x=>x.postKey===k && x.severity==="blocking").length)
 for(const t of tasks.filter(t=>t.postKeys.includes(k)))console.log("  ",line(t.owner),t.invalid?"invalid":line(t.action).slice(0,181))
}
for(const model of new Set(data.usage.map(x=>x.model))){
 const rows=data.usage.filter(x=>x.model===model)
 const sum=f=>rows.reduce((s,row)=>s+(f(row.usage)||0),0)
 console.log("MODEL",line(model),rows.length,sum(u=>u.input_tokens),sum(u=>u.input_tokens_details?.cached_tokens),sum(u=>u.input_tokens_details?.cache_write_tokens),sum(u=>u.output_tokens))
}
"""
p=subprocess.run(["node","--import","tsx","-e",audit],cwd=target,user="unda",group="unda",extra_groups=[],
 env={"PATH":os.environ["PATH"],"HOME":"/tmp","NODE_ENV":"production"},capture_output=True,timeout=20)
if p.returncode: raise SystemExit("scope check failed")
print(p.stdout.decode("ascii")[:4000])
