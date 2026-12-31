#!/bin/bash
""":"
exec sudo python3 -I -B "$0" "$@"
":"""
"""Vineyard, wording only. Same 6 + 6 commissions. Read-only, no web preview. Console display of checked results only."""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import resource
import shutil
import socket
import subprocess
import sys


def check(ok):
    if not ok:
        raise RuntimeError("precondition")


def run(mode):
    check((mode in ("c","r","s") or mode.isdigit() and 1<=int(mode)<=60) and len(sys.argv)<=2)
    spec = importlib.util.spec_from_file_location("release", Path(__file__).resolve().with_name("u61.py"))
    u = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(u)
    head = u.r.git("rev-parse", "--verify", "HEAD").decode().strip()
    check(head=="04629cf265f96f4c77792a4f3e34b25d0fea15ce")
    u.manifest(head)
    target = u.r.ROOT / head[:12]
    save = u.r.BACKUPS / ("unda-u61-" + target.name)
    check(u.r.working(u.r.WEB) == target)
    u.check_stage(save, head, target, True)
    u.seal(save, target, head)

    # Run the sealed copy as the application user. No credentials in argv,
    # console output, temporary files, or the privileged process environment.
    env = u.r.environment()
    keep = {"OPENAI_POST_WRITER_MODEL","OPENAI_POST_REVIEW_MODEL","OPENAI_EDITOR_SUMMARY_MODEL","UNDA_ACCESS_MODE", "DATABASE_URL", "BILLING_MODE", "OPENAI_POST_PLANNER_MODEL", "OPENAI_PLANNING_MODEL"}
    check(env.get("OPENAI_API_KEY") and env.get("UNDA_ACCESS_MODE")=="closed-beta" and env.get("SOCIAL_STUDIO_ENABLED") != "false")
    import pwd,stat
    from time import time
    from tempfile import mkstemp
    account=pwd.getpwnam("unda")
    folder=Path("/var/lib/unda-weekly-experiment")
    check(folder.is_dir() and folder.resolve()==folder and folder.stat().st_uid in (account.pw_uid,0))
    def private(p):
        st=p.lstat()
        check(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_size<600000 and st.st_mode & 0o077==0)
        with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW)) as f:
            return json.load(f)

    prior=private(folder/"vine-70-choices.json")
    check(prior["model"]=="gpt-6.3-astra" and prior["matched"] and len(prior["rows"])==12)
    prior_hash=prior["rows"][0]["hash"]
    check(all(t["hash"]==prior_hash for t in prior["rows"]) and len(prior_hash)==64)
    report_file=folder/"vine-71-choices.json"
    marker=folder/"vine-71-run.lock"
    def present(job,which=0):
        import textwrap
        import re
        rows=job["rows"]
        check(len(rows)==12 and all(t["arm"] in ("A","B") for t in rows))
        if not which:
            print("V71",job["model"],"same_input",len(set(t["hash"] for t in rows))==1,"matched",job["matched"],"unique",len(set(t["digest"] for t in rows if "order" in t)))
            for arm in ("A","B"):
                rr=[t for t in rows if t["arm"]==arm]
                usage=[u for t in rr for u in t["usage"]]
                print(arm,"calls",len(usage),"input",sum(u["input"] for u in usage),"cached",sum(u["cached"] for u in usage),"out",sum(u["output"] for u in usage),"usd",round(sum(u["usd"] or 0 for u in usage),6))
                for j,t in enumerate(rr):
                    if "order" not in t:
                        print(arm+str(j+1),"invalid",t.get("failure","unknown"))
                        continue
                    o=t["order"]
                    check(o["producer"] in ("photographer","illustrator","both") and o["format"] in ("image","carousel") and o["aspect"] in ("4:5","1:1"))
                    txt=o["brief"]+" "+" ".join(f["request"] for f in o["frames"])
                    print(arm+str(j+1),o["producer"],o["format"],o["aspect"],len(o["frames"]),t["digest"][:6],",".join(tag for tag,r in [('photo','ფოტო|photo'),('plan','სქემ|გეგმ|ნახაზ'),('fence','ღობ'),('valiko','ვალიკ')] if re.search(r,txt,re.I)))
            return
        ka="აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ"
        en="abgdevzTiklmnopJrstufqRySCcZwWxjh"
        table=str.maketrans(ka,en)
        lines=[]
        def emit(key,val):
            for row in str(val).splitlines():
                s=(key+" "+row.replace("RODO","@R@O@D@O").translate(table)).replace("„",'"').replace("“",'"').replace("”",'"').replace("—","-").replace("–","-").replace("…","...").replace("→","->")
                s=" ".join(s.split())
                lines.extend(textwrap.wrap(s.encode("ascii","replace").decode(),78))
                key=""

        for arm in ("A","B"):
            for j,t in enumerate(t for t in rows if t["arm"]==arm):
                if "order" in t:
                    o=t["order"]
                    emit(arm+str(j+1),o["brief"] if which<31 else " / ".join(f["request"] for f in o["frames"]))
        i=(which-1)%30
        print("V71",which,"/",(len(lines)+20)//21)
        print("\n".join(lines[21*i:21*i+21]))
    if os.path.lexists(report_file):
        job=private(report_file)
        if mode=="s":
            import re
            for title,d in [("old",prior),("new",job)]:
                for arm in "AB":
                    rr=[t["order"] for t in d["rows"] if t["arm"]==arm and "order" in t]
                    briefs=[o["brief"] for o in rr]
                    alltext=[o["brief"]+" "+" ".join(f["request"] for f in o["frames"]) for o in rr]
                    print(title,arm,"n",len(rr),"brief / brief+frames")
                    for k,pat in [("glance","ერთი შეხედვით"),("fence","ღობ"),("plan","გეგმ|სქემ|ნახაზ"),("top","ზემოდან|ზევიდან|ზედხედ"),("photo","ფოტო|photo")]:
                        print(k,*(sum(bool(re.search(pat,v,re.I)) for v in vs) for vs in [briefs,alltext]))
        else:present(job,int(mode) if mode.isdigit() else 0)
        return
    check(mode in ("c","r"))
    if mode=="r":
        keep.add("OPENAI_API_KEY")
    config = {name: env[name] for name in keep if env.get(name)}
    config["priorHash"]=prior_hash
    node = shutil.which("node")
    source = r'''// Independent commissions on exactly one idea. Access is read-only. No post edits, media queue, credits,
// approval or publishing. A separate private experiment report is owner-gated.
import {readFileSync,existsSync} from "node:fs"
import {createHash} from "node:crypto"
import {Pool} from "pg"
import {studioProfile,withinStudio} from "./src/infrastructure/postgres/studio-access"
import {readPlanningRun} from "./src/infrastructure/postgres/weekly-planning-store"
import {readWeeklyPosts} from "./src/infrastructure/postgres/weekly-posts-store"
import {advanceEditorial} from "./src/application/weekly-planning/editorial"
import {CHANNEL_DECISION,VISUAL_OPTIONS} from "./src/blueprints/social/weekly-planning/editorial"
import {privateNoteIssues} from "./src/blueprints/social/weekly-planning/validation"
import {createBrandReasoner,type BrandModelCall,type BrandModelRun} from "./src/infrastructure/models/brand-reasoning"
import {validateSchema} from "./src/blueprints/social/brand-discovery/validation"
import {postStageModel} from "./src/infrastructure/models/runtime-policy"
import {LONG_CONTEXT_TOKENS,usageCost} from "./src/application/admin-console/prices"
const week='2026-12-28', mode=process.env.VINEYARD_MODE
const stat:Record<string,number>={step:0}
function check(ok:unknown):asserts ok{if(!ok)throw Error("stop")}
const sha=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex")
const obj=(properties:Record<string,unknown>)=>({type:"object",properties,required:Object.keys(properties),additionalProperties:false})
const str=(n=860,min=1)=>({type:"string",minLength:min,maxLength:n})
const opt=(...v:string[])=>({type:"string",enum:v})
const problems=(v:unknown)=>/@|https?:|(?:[0-9][\s()-]*){9}|\b(?:key|secret|password|token|credential|session|bearer)\b|[A-Za-z0-9_-]{38,}/iu.test(JSON.stringify(v))
const out:Record<string,unknown>={}

type Input={ideas:{ideaKey:string;title:string;concept:string;condition?:string|null;directorNote?:string|null}[];brief?:string;channel:string;formats:string[];requestedCount:number|null;[k:string]:unknown}
const config=JSON.parse(readFileSync(0,"utf8"))
async function main(){
 check(mode==="c"||mode==="r")
 for(const k of ["DATABASE_URL","BILLING_MODE","UNDA_ACCESS_MODE","OPENAI_API_KEY","OPENAI_POST_WRITER_MODEL","OPENAI_PLANNING_MODEL"]) if(typeof config[k]==='string')process.env[k]=config[k]
 check(config.UNDA_ACCESS_MODE==="closed-beta" && config.DATABASE_URL && process.getuid?.()!==0)
 const db=new Pool({connectionString:config.DATABASE_URL,max:2,connectionTimeoutMillis:9500,options:"-c statement_timeout=15000 -c default_transaction_read_only=on"})
 try {
 stat.step=1
 const {rows}=await db.query(`SELECT r.id,r.owner_user_id AS owner,r.brand_id AS brand
 FROM weekly_planning_runs r JOIN brand_profiles p ON p.brand_id=r.brand_id AND NOT p.archived
 JOIN social_strategies s ON s.id::text=r.payload#>>'{socialStrategy,id}' AND s.status='approved' AND s.revision=4
 AND s.owner_user_id=r.owner_user_id AND s.brand_id=r.brand_id
 WHERE lower(p.website) IN ('https://rodo.ge/','https://rodo.ge','rodo.ge') AND r.week_start=$1::date AND r.version=3
 AND r.status IN ('ready','approved') AND EXISTS(SELECT 1 FROM weekly_planning_events e
 WHERE e.run_id=r.id AND e.kind='studio-order' AND e.payload->>'state'='done') LIMIT 2`,[week])
 check(rows.length===1)
 const {id,owner,brand}=rows[0]
 await withinStudio(owner,brand,async()=>{
 stat.step=2
 check(await studioProfile(db,owner,brand))
 const run=await readPlanningRun(db,owner,id)
 const posts=await readWeeklyPosts(db,owner,id)
 check(run && posts && run.brandId===brand && run.ownerId===owner && run.week===week && run.version===3 && posts.payload.studioReview)
 const p=posts.payload
 const post=p.outline?.posts[2]
 check(post && post.dayOffset===6 && post.channels.length===1 && post.channels[0]?.channel==="facebook" && post.format==="carousel" && post.title.includes("მობრუნდები") && post.creativeDirectionKey)
 const w=structuredClone(p.editorial)
 const chosen=w?.selections?.[post.creativeDirectionKey]
 check(w && w.ideas && chosen && w.first.facebook)
 stat.step=3
 const prev=await db.query(`SELECT input_hash FROM weekly_planning_model_runs WHERE run_id=$1 AND step='channel_facebook_first'
 AND prompt_version='channel-author-v6' AND validation_errors='[]'::jsonb`, [id])
 check(prev.rowCount)
 delete w.first.facebook;delete w.assignment;w.replies={}
 let base:Input|undefined
 const stop={}
 let match=false
 for(const [a,b] of [[-1,-1],[1,1],[1,0],[0,0],[0,1]]){
   const trial=structuredClone(run)
   if(a!==-1 && trial.payload.production) Object.assign(trial.payload.production,{aiVideo:!!a,instagramVideoStory:!!b})
   const got:BrandModelCall[]=[]
   try{await advanceEditorial(trial,{...p,editorial:w},()=>async call=>{got.push(call);throw stop},async()=>[])}catch(err){if(err!==stop)throw err}
   const call=got[0]
   check(call?.step==="channel_facebook_first" && call.version==="channel-author-v6")
   const raw=call.input as Input
   check(!("original" in raw) && !("peer" in raw) && raw.channel==="facebook")
   base??=raw
   if(prev.rows.some(x=>x.input_hash===sha(raw))){match=true;base=raw;break}
 }
 check(base)
 const seed=base.ideas.find(i=>chosen.ideaKey && i.ideaKey===chosen.ideaKey)
 const core=seed??{title:post.title,concept:post.brief.job,takeaway:post.brief.takeaway}
 stat.seed=Number(!!seed);stat.matched=Number(match);stat.ideas=base.ideas.length
 const {ideas,formats,requestedCount,...background}=base
 const priorInput={...background,idea:core,placementDate:"2027-01-03",formats:["image","carousel"],requestedCount:1}
 check(sha(priorInput)===config.priorHash)
 stat.previous=1
 check(seed && "directorNote" in seed && seed.directorNote && seed.concept.startsWith("ვენახის ორ წარმოსახვით გეგმაზე"))
 const firstTwo=seed.concept.match(/^[^.]+\.[^.]+\./u)?.[0]
 check(firstTwo && firstTwo.includes("ღობე") && firstTwo.includes("ბოლო ვაზთან") && seed.concept.slice(firstTwo.length).includes("ვალიკო"))
 const revision="ორ ვენახში რიგებს შორის მანძილი ერთნაირია. ერთში რიგის ბოლოს თავისუფალი სივრცეა, მეორეში კი ღობე თითქმის ბოლო ვაზთან დგას."
 const revised={...seed,concept:revision+seed.concept.slice(firstTwo.length)}
 const authorInput={...priorInput,idea:revised}
 const restored={...authorInput,idea:{...revised,concept:firstTwo+revised.concept.slice(revision.length)}}
 check(sha(restored)===config.priorHash && authorInput.idea.directorNote===seed.directorNote && sha(authorInput)!==config.priorHash)
 stat.note=1
 stat.wording=1
 const brandName=run.payload.basis.payload.understanding?.name??"RODO"
 const brandPositioning=run.payload.basis.payload.understanding?.positioning??""
 const notes=[run.payload.priority,run.payload.revisionNote,...(run.payload.editorInstructions??[])].filter((t):t is string=>!!t)

 check(match && seed && seed.ideaKey==="i2" && seed.title.includes("რიგის ბოლოს") && seed.directorNote?.includes("ღობეა"))
 check(!problems(core) && !privateNoteIssues(core,notes).length)
 const model=postStageModel("writing")
 check(model==="gpt-6.3-astra")
 stat.step=4
 if(mode==="c")return
 check(config.OPENAI_API_KEY)
 const [opening,,autonomy]=CHANNEL_DECISION.split("\n")
 check(opening && autonomy && autonomy.includes("final creative say"))
 const instructions=[opening,autonomy,VISUAL_OPTIONS,
 "For this one Facebook feed idea, send your chosen visual colleague the actual still-image commission. Own your Facebook copy. Decide the image direction, specialist and format independently. For one image provide one frame with empty heading and body. For a carousel use two to six frames with the exact card words (nonempty body) that the platform will typeset separately. For either format, use the brief and each frame's request however you normally would when ordering work. The audience and intended use can be included as you see fit. Return only the commission including caption. The supplied date concerns the post, not a publishing authorization. No fabricated evidence, permissions or unsupported commitments."].join("\n")
 type Job={producer:"illustrator"|"photographer"|"both";format:"image"|"carousel";aspect:"1:1"|"4:5";caption:string;brief:string;frames:Array<{request:string;heading:string;body:string}>}
 const schema=obj({producer:opt("photographer","illustrator","both"),format:opt("image","carousel"),aspect:opt("1:1","4:5"),caption:str(2400),brief:str(1600),frames:{type:"array",minItems:1,maxItems:6,items:obj({request:str(940),heading:str(160,0),body:str(500,0)})}})

 const detail="ჩვენს ფოტოგრაფს შეუძლია შექმნას ფოტორეალისტური გამოსახულება წარმოსახვითი გარემოთი, პერსონაჟებით, განათებითა და რაკურსით. მას შეუძლია ერთი კომპოზიციის ფარგლებში სხვადასხვა გარემოების მოდელირება. ფოტოგრაფისა და ილუსტრატორის შესაძლებლობები თანაბრად ხელმისაწვდომია. ორივეს შეუძლია დამოუკიდებლად ან ერთმანეთთან თანამშრომლობით იმუშაოს."
 const alternative=instructions.replace(VISUAL_OPTIONS,VISUAL_OPTIONS+"\n"+detail)
 check(alternative!==instructions && alternative.replace("\n"+detail,"")===instructions)
 const hash=sha(authorInput)
 const doOne=async (arm:"A"|"B")=>{
 const usage:Array<Record<string,number|string|null|boolean>>=[]
 const record=async(r:BrandModelRun)=>{
  const u=r.usage as {input_tokens?:number;output_tokens?:number;input_tokens_details?:{cached_tokens?:number}}
  const input=u?.input_tokens??0,output=u?.output_tokens??0,cached=u?.input_tokens_details?.cached_tokens??0
  const usd=input||output?usageCost({model:r.model,day:week,long:input>LONG_CONTEXT_TOKENS,input,output,cached,cacheWrite:0,seconds:0}):null
  usage.push({step:r.step,model:r.model,input,output,cached,usd,valid:!r.validationErrors.length})
  stat.calls=(stat.calls??0)+1
  check(r.inputHash===hash && r.model===model)
 }
 const call=async<T,>(step:string,prompt:string,input:unknown,schema:Record<string,unknown>,extra:(v:T)=>string[]=()=>[])=>{
  const validate=(v:unknown)=>{
   const errors=validateSchema(v,schema)
   if(errors.length)return errors
   if(problems(v))return ["Do not include links, contact details, credentials or internal identifiers."]
   return [...privateNoteIssues(v,notes),...extra(v as T)]
  }
  const instance=createBrandReasoner(record,{model,reasoningEffort:"low",requestTimeoutMs:110000,singleAttempt:true})
  const response=await instance<T>({step,version:"rodo-commission-v1",prompt,input,schema,validate})
  check(!validate(response).length)
  return response
 }
 const prompt=arm==="A"?instructions:alternative
 try{
 const order=await call<Job>("facebook_commission",prompt,structuredClone(authorInput),schema,j=>j.format==="image"?j.frames.length!==1||j.frames.some(f=>f.body||f.heading)?["One image requires exactly one frame without typeset text."]:[]:j.frames.length<2||j.frames.some(f=>!f.body.trim())?["A carousel requires two to six cards with nonempty bodies."]:[])

 check(usage.length===1 && usage[0]?.valid && sha(authorInput)===hash)
 return {arm,hash,order,usage,digest:sha(order)}
 }catch(e){
 const msg=e instanceof Error?e.message:""
 const failure=/^MODEL_HTTP_[0-9]{3}$/.test(msg)?msg:msg.startsWith("MODEL_CONTRACT")?"invalid":e instanceof Error && e.name==="TimeoutError"?"timeout":"other"
 return {arm,hash,usage,failure}
 }
 }
 const rows=[]
 for(const first of ["A","B","B","A","A","B"] as const){
   const pair=await Promise.all([doOne(first),doOne(first==="A"?"B":"A")])
   rows.push(...pair)
   process.stderr.write("V71 pairs "+(rows.length/2)+" accepted "+rows.filter(t=>t.order).length+"\n")
 }
 stat.step=5
 stat.valid=rows.filter(t=>t.order).length
 out.capture={model,matched:match,rows,revision,firstTwo,originalHash:config.priorHash,commentUnchanged:authorInput.idea.directorNote===seed.directorNote}
 })
 }finally{await db.end()}
}
main().catch((err:any)=>{stat.error=1;stat.line=Number(err.stack?.split("\n").find((l:string)=>l.includes("[eval]")&&!l.includes("at check "))?.match(/:(\d+):\d+/)?.[1]??0);stat.guard=Number(err.message==="stop");if(/^\d{5}$/.test(err.code??""))stat.sql=Number(err.code);process.exitCode=1}).finally(()=>process.stdout.write(JSON.stringify({stat,...out})))
'''
    transform = subprocess.run([node,"-e","process.stdout.write(require('esbuild').transformSync(require('fs').readFileSync(0,'utf8'),{loader:'ts',format:'cjs',target:'es2022'}).code)"],
        user="unda",group="unda",extra_groups=[],cwd=target,timeout=15,env={"PATH":os.environ["PATH"]},
        input=source.encode(),capture_output=True,check=True)

    if mode=="r":
        with open(marker,"x") as f: f.write("V71 started")
    proc=subprocess.Popen([node,"--import","tsx","-e",transform.stdout.decode()],
        user="unda", group="unda", extra_groups=[], cwd=target, stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
        env={"PATH":os.environ["PATH"],"PGUSER":"unda","NODE_ENV":"production","VINEYARD_MODE":mode})
    import re,threading
    def progress():
        for line in proc.stderr:
            if re.fullmatch(b"V71 pairs [1-6] accepted [0-9]{1,2}\n",line):print(line.decode().strip(),flush=True)
    thr=threading.Thread(target=progress,daemon=True)
    thr.start()
    proc.stdin.write(json.dumps(config).encode())
    proc.stdin.close()
    def stop():
        if proc.poll() is None:proc.kill()
    timer=threading.Timer(760,stop)
    timer.daemon=True
    timer.start()
    try:
        data=json.loads(proc.stdout.read())
        proc.wait(timeout=20)
    finally:
        timer.cancel()
    thr.join(timeout=4)
    report=data["stat"]
    check(isinstance(report,dict) and len(report)<=24)
    check(all(k.isascii() and k.isalpha() and len(k)<=32 and type(v) is int and 0<=v<1000000 for k,v in report.items()))
    print("V71","STOP" if proc.returncode else "OK",json.dumps(report,sort_keys=True),flush=True)
    if not proc.returncode and mode=="r":
        item=data["capture"]
        check(len(item["rows"])==12 and item["matched"] and item["model"]=="gpt-6.3-astra")
        with open(report_file,"x") as f: json.dump(item,f,ensure_ascii=False)
        present(item)
    sys.exit(1 if proc.returncode else 0)
if __name__ == "__main__":
    os.umask(0o077)
    os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    try:
        check(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
              and socket.gethostname().split(".")[0] == "unda-prod-01")
        with open("/run/lock/unda-vine67.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            run(sys.argv[1] if len(sys.argv) > 1 else "c")
    except Exception as exc:
        import traceback;print("V71 STOP",type(exc).__name__,traceback.extract_tb(exc.__traceback__)[-2].lineno)
        sys.exit(1)
