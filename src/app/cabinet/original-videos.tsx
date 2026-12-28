"use client"

import {useEffect,useId,useRef,useState} from "react"
import type {Placement} from "../../lib/brand/week"

const labels = {"facebook-reel":"Facebook Reel","instagram-reel":"Instagram Reel","instagram-video_story":"Instagram Story"}
type Destination=keyof typeof labels
type Analysis={summary:string;recommendation:string;facebook:string;instagram:string;hold:boolean}
export type Video={id:string;title:string;seconds:number;audio:boolean;aiGenerated:boolean;analysis:Analysis|null}
type Library={videos:Video[];destinations:Destination[]}
type Props={
  brand:string
  mode:"brand"|"posts"|"week"
  placement?:Placement
  onPick?:(id:string)=>void
  onBusy?:(busy:boolean)=>void
}
const chunkBytes=512*1024
const url=(brand:string,action:string,id?:string)=>"/cabinet/brand?original="+action+"&brand="+encodeURIComponent(brand)+(id?"&id="+encodeURIComponent(id):"")
const failure="პასუხი ვერ მივიღეთ. ხელახლა ცდამდე განაახლე სია და გადაამოწმე ჩანაწერი."
class VideoError extends Error {}
const message=(e:unknown)=>e instanceof VideoError?e.message:failure
async function request<T>(path:string,signal:AbortSignal,data?:object):Promise<T>{
  const r=await fetch(path,{cache:"no-store",redirect:"error",signal,...(data?{method:"POST",
    headers:{"Content-Type":data instanceof Blob?"application/octet-stream":"application/json"},
    body:data instanceof Blob?data:JSON.stringify(data)}:{})})
  const result=await r.json().catch(()=>null)
  if(!r.ok||!result){
    const info=r.status===403?"შეამოწმე ბრენდი და ანგარიშის წვდომა.":r.status===413?"ფაილი ზედმეტად დიდია.":failure
    throw new VideoError(typeof result?.error==="string"?result.error:info)
  }
  return result as T
}

// Processing runs out of band. Only the private status read may be repeated.
export async function processVideo(brand:string,task:"finish"|"analyze",data:{id:string;context?:string;consent?:true},signal:AbortSignal){
  type Outcome={pending:true}|{video:Video}
  let answer=await request<Outcome>(url(brand,task),signal,data)
  for(let count=0;"pending" in answer;count++){
    if(count>=80)throw new VideoError("დამუშავება გრძელდება. შედეგის სანახავად ცოტა ხანში განაახლე სია.")
    signal.throwIfAborted()
    await new Promise<void>((resolve,reject)=>{
      const cancel=()=>{clearTimeout(timer);reject(signal.reason)}
      const timer=setTimeout(()=>{signal.removeEventListener("abort",cancel);resolve()},3000)
      signal.addEventListener("abort",cancel,{once:true})
    })
    answer=await request<Outcome>(url(brand,"status",data.id)+"&task="+task,signal)
  }
  return answer.video
}

export async function uploadVideo(brand:string,file:File,title:string,aiGenerated:boolean,rights:boolean,
  signal:AbortSignal,progress:(percent:number)=>void){
  if(!rights||!title.trim()||title.trim().length>100)throw new VideoError("შეავსე სათაური და დაადასტურე გამოყენების უფლება.")
  if(!file.size||file.size>64*1024*1024||!(/\.(mov|mp4)$/i.test(file.name)||["video/mp4","video/quicktime"].includes(file.type)))
    throw new VideoError("აირჩიე MP4 ან MOV ფაილი, მაქსიმუმ 64 მბ.")
  const {id}=await request<{id:string}>(url(brand,"begin"),signal,{size:file.size,title:title.trim(),aiGenerated,rights:true})
  for(let offset=0;offset<file.size;offset+=chunkBytes){
    const chunk=file.slice(offset,offset+chunkBytes)
    const sent=await request<{ok:boolean}>(url(brand,"chunk",id)+"&index="+offset/chunkBytes,signal,chunk)
    if(!sent.ok)throw new VideoError(failure)
    progress(Math.floor((offset+chunk.size)*100/file.size))
  }
  return processVideo(brand,"finish",{id},signal)
}

export function FilmingBrief({item}:{item:Placement}){
  return <details className="ov-brief">
    <summary>რა გადავიღო ამ პოსტისთვის?</summary>
    <p>{item.title.trim()?"„"+item.title.trim()+"“ · ":""}{item.why.trim()}</p>
    <p>გადაიღე ვერტიკალურად. {item.format==="video_story"?"ერთ კადრში აჩვენე ყველაზე საინტერესო მომენტი. ტექსტისთვის ზედა და ქვედა კიდეები თავისუფალი დატოვე.":
      "დაიწყე მთავარი მოქმედებით, ახლოდან გვაჩვენე ერთი დეტალი და ბოლოს შედეგზე ორი წამით შეჩერდი."} შეინარჩუნე ბუნებრივი ხმა.</p>
    <small>თუ ვიდეოს ვერ მოასწრებ, ამ პოსტისთვის შეგიძლია ფოტო შეარჩიო ან თარიღი შეცვალო. დანარჩენი გეგმა ძალაში დარჩება.</small>
  </details>
}

function Uploader({send,busy,suggested}:{send:(file:File,title:string,ai:boolean)=>void;busy:boolean;suggested:string}){
  const [file,choose]=useState<File|null>(null),[title,rename]=useState(""),[source,origin]=useState(""),[rights,agree]=useState(false)
  return <div className="ov-stack ov-upload">
    <label>ვიდეოს ატვირთვა
      <input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" disabled={busy} onChange={e=>{
        const next=e.target.files?.[0]??null
        choose(next);agree(false);origin("")
        rename((suggested.trim()||next?.name.replace(/\.[^.]+$/,"")||"").slice(0,100))
      }}/>
    </label>
    <small>ვერტიკალური MP4 ან MOV · 3–60 წამი · მაქსიმუმ 64 მბ. ვიდეოს 9:16 ფორმატს მოვარგებთ კადრის მოჭრის გარეშე.</small>
    <small>ვიდეო · H.264 ან HEVC. ხმა · AAC, PCM ან უხმო ჩანაწერი.</small>
    {file&&<>
      <label>სათაური შენთვის<input value={title} disabled={busy} maxLength={100} onChange={e=>rename(e.target.value)}
        onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/></label>
      <label>როგორ შეიქმნა ვიდეო?
        <select value={source} disabled={busy} onChange={e=>origin(e.target.value)}>
          <option value="">აირჩიე წყარო</option><option value="real">რეალური ჩანაწერია</option>
          <option value="ai">AI-ით შეიქმნა ან მნიშვნელოვნად შეიცვალა</option>
        </select>
      </label>
      <label className="ov-check"><input type="checkbox" checked={rights} disabled={busy} onChange={e=>agree(e.target.checked)}/>
        მაქვს ვიდეოს, ხმისა და კადრში მოხვედრილი ადამიანების გამოსახულების გამოყენების უფლება.</label>
      <div><button type="button" className="cab-button" disabled={busy||!rights||!source||!title.trim()}
        onClick={()=>send(file,title,source==="ai")}>ბრენდის მასალებში შენახვა</button></div>
    </>}
  </div>
}

const preferred=(p?:Placement):Destination|""=>p?.channel==="facebook"?"facebook-reel":p?.channel==="instagram"?
  (p.format==="video_story"?"instagram-video_story":"instagram-reel"):""

export function VideoEditor({row,destinations,placement,busy,analyze,draft}:{
  row:Video;destinations:Destination[];placement?:Placement|undefined;busy:boolean
  analyze:(context:string)=>void;draft:(destination:Destination,caption:string)=>void
}){
  const [consent,approve]=useState(false),[reviewed,review]=useState(false)
  const [context,describe]=useState(placement?[placement.title,placement.why].join("\n").slice(0,1000):"")
  const target=preferred(placement)
  const [dest,select]=useState<Destination|"">(target&&destinations.includes(target)?target:"")
  const [copy,edit]=useState<Partial<Record<Destination,string>>>({})
  const result=row.analysis,story=dest==="instagram-video_story"
  const suggestion=story||!dest?"":(dest==="facebook-reel"?result?.facebook:result?.instagram)??""
  const caption=dest&&!story?copy[dest]??suggestion:""
  const change=(value:string)=>{if(dest){edit({...copy,[dest]:value});review(false)}}
  return <div className="ov-stack">
    {result?<div className="ov-stack">
      <strong>რა ჩანს და ისმის ვიდეოში</strong><p>{result.summary}</p>
      {result.hold&&<strong role="alert">გამოქვეყნებამდე შენი გადაწყვეტილებაა საჭირო.</strong>}
      <p>{result.recommendation}</p>
    </div>:<details className="ov-brief">
      <summary>შეფასება და ტექსტის მომზადება</summary>
      <div className="ov-stack">
        <label>რა გინდა მაყურებელმა გაიგოს? · სურვილისამებრ
          <textarea maxLength={1000} rows={3} value={context} disabled={busy} onChange={e=>{describe(e.target.value);approve(false)}}/>
        </label>
        <label className="ov-check"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>approve(e.target.checked)}/>
          თანახმა ვარ, UNDA-მ Google-ს ერთჯერადი შეფასებისთვის გადასცეს ვიდეო ხმით, ჩემი ჩანაწერი, ბრენდის სახელი და სტრატეგიის მიზანი.</label>
        <div><button className="cab-tool" type="button" disabled={busy||!consent}
          onClick={()=>{approve(false);review(false);analyze(context)}}>ვიდეოს შეფასება</button></div>
      </div>
    </details>}
    {!destinations.length?<p>ვიდეო პირადია. გამოსაქვეყნებლად <a href="/cabinet?tab=connections">შეამოწმე არხების კავშირი →</a></p>:<>
      {placement&&(!target||!destinations.includes(target))&&<small>გეგმაში შერჩეული არხი ან ფორმატი ჯერ მიუწვდომელია. სხვა არხის არჩევა გეგმას არ შეცვლის.</small>}
      <label>სად გინდა გამოქვეყნება?
        <select disabled={busy} value={dest} onChange={e=>{select(e.target.value as Destination|"");review(false)}}>
          <option value="">აირჩიე არხი და ფორმატი</option>
          {destinations.map(d=><option key={d} value={d}>{labels[d]}</option>)}
        </select>
      </label>
      {dest&&<>
        {story?<small>სთორიში მხოლოდ ვიდეო გამოჩნდება. ცალკე აღწერა არ დაემატება.</small>:<label>პოსტის ტექსტი<textarea maxLength={2200} rows={5} value={caption} disabled={busy} onChange={e=>change(e.target.value)}/></label>}
        {suggestion&&suggestion!==caption&&<details><summary>გუნდის ვარიანტი</summary>
          <p>{suggestion}</p><button className="cab-tool" type="button" disabled={busy} onClick={()=>change(suggestion)}>ამ ტექსტის გამოყენება</button></details>}
        <label className="ov-check"><input type="checkbox" disabled={busy} checked={reviewed} onChange={e=>review(e.target.checked)}/>
          {result?.hold?"რეკომენდაცია გავითვალისწინე. ":""}გადავამოწმე ვიდეო{row.audio?", ხმა":""} და გამოყენების უფლება. მზად ვარ მონახაზის შესაქმნელად.</label>
        <div><button type="button" className="cab-button" disabled={busy||!reviewed||caption.length>2200}
          onClick={()=>{review(false);draft(dest,caption)}}>პირადი მონახაზის შექმნა →</button></div>
        <small>შემდეგ ეკრანზე გადაამოწმებ ანგარიშს და ცალკე დაადასტურებ გამოქვეყნებას ან აირჩევ დროს.</small>
      </>}
    </>}
  </div>
}

function LibraryPanel({brand,mode,placement,onPick,onBusy}:Props){
  const [data,save]=useState<Library|null>(null),[picked,pick]=useState(placement?.videoId??"")
  const [busy,lock]=useState(false),[progress,report]=useState<number|null>(null),[error,fail]=useState("")
  const [notice,notify]=useState(""),[refresh,reload]=useState(0),[epoch,reset]=useState(0)
  const [compose,open]=useState(mode==="posts"),[removing,confirm]=useState(false)
  const pending=useRef<AbortController|null>(null)
  const week=mode==="week",id=week?(placement?.videoId??""):picked
  const row=data?.videos.find(r=>r.id===id)
  useEffect(()=>{
    const ctrl=new AbortController()
    void request<Library>(url(brand,"list"),ctrl.signal).then(v=>{if(!ctrl.signal.aborted)save(v)})
      .catch(e=>{if(!ctrl.signal.aborted)fail(message(e))})
    return ()=>{ctrl.abort();pending.current?.abort()}
  },[brand,refresh])
  function select(value:string){
    pick(value);onPick?.(value);confirm(false);notify("");fail("")
  }
  async function run(label:string,fn:(signal:AbortSignal)=>Promise<()=>void>){
    if(pending.current||!data)return
    const ctrl=new AbortController()
    pending.current=ctrl
    fail("");notify(label);lock(true);onBusy?.(true)
    try{
      const apply=await fn(ctrl.signal)
      if(!ctrl.signal.aborted){notify("");apply()}
    }catch(e){
      if(!ctrl.signal.aborted){notify("");fail(message(e))}
    }finally{
      if(!ctrl.signal.aborted){pending.current=null;lock(false);onBusy?.(false);report(null)}
    }
  }
  function upload(file:File,title:string,ai:boolean){
    void run("ვიდეო იტვირთება…",async signal=>{
      const video=await uploadVideo(brand,file,title,ai,true,signal,n=>{if(!signal.aborted)report(n)})
      return ()=>{
        save(v=>v&&({...v,videos:[video,...v.videos.filter(r=>r.id!==video.id)]}))
        select(video.id);reset(x=>x+1);notify("ვიდეო შეინახა. ის მხოლოდ შენთვისაა ხელმისაწვდომი.")
      }
    })
  }
  return <div className="ov-stack">
    {!data&&!error&&<small role="status">ვიდეოების სია იტვირთება…</small>}
    {data&&<>
      <div className="ov-line">
        <label>{week?"ამ პოსტის ვიდეო":"შენახული ვიდეოები"} · {data.videos.length}
          <select value={id} disabled={busy} onChange={e=>select(e.target.value)}>
            <option value="">{week?"ვიდეოს მოგვიანებით დავამატებ":"აირჩიე შენახული ვიდეო"}</option>
            {id&&!row&&<option value={id} disabled>ვიდეო მიუწვდომელია</option>}
            {data.videos.map(v=><option value={v.id} key={v.id}>{v.title} · {Math.round(v.seconds)} წმ</option>)}
          </select>
        </label>
        <button type="button" className="cab-tool" disabled={busy} onClick={()=>{fail("");save(null);reload(x=>x+1)}}>სიის განახლება</button>
      </div>
      <details className="ov-brief" key={epoch} open={!id&&!data.videos.length}>
        <summary>ახალი ვიდეოს დამატება</summary>
        <Uploader busy={busy} suggested={placement?.title??""} send={upload}/>
      </details>
    </>}
    {progress!==null&&<div className="ov-stack">
      <progress max={100} value={progress} aria-label="ვიდეოს ატვირთვა"/>
      <small role="status">{progress<100?progress+"%":"სერვერი ვიდეოს ამოწმებს და ამზადებს…"}</small>
    </div>}
    {notice&&progress!==100&&<small role="status">{notice}</small>}
    {error&&<p role="alert">{error} {!data&&<button className="cab-tool" type="button" onClick={()=>{fail("");reload(x=>x+1)}}>ხელახლა ცდა</button>}</p>}
    {id&&data&&!row&&<p role="alert">ეს ვიდეო აღარ ჩანს ბრენდის მასალებში. შეარჩიე სხვა ჩანაწერი.</p>}
    {row&&data&&<div className="ov-preview">
      <div className="ov-stack">
        <video key={row.id} src={url(brand,"video",row.id)} controls playsInline preload="metadata" aria-label={row.title}/>
        <small>{row.title} · {Math.round(row.seconds)} წმ · {row.audio?"ხმით":"უხმო"} · {row.aiGenerated?"AI ვიდეო":"რეალური ჩანაწერი"}</small>
        {mode==="brand"&&(removing?<div className="ov-stack">
          <strong>წავშალოთ ეს ვიდეო ბრენდის მასალებიდან?</strong>
          <button className="cab-tool" disabled={busy} type="button" onClick={()=>void run("ვიდეო იშლება…",async signal=>{
            await request(url(brand,"remove"),signal,{id})
            return ()=>{save({...data,videos:data.videos.filter(v=>v.id!==id)});select("");notify("ვიდეო წაიშალა.")}
          })}>ვიდეოს წაშლა</button>
          <button className="cab-tool" disabled={busy} type="button" onClick={()=>confirm(false)}>გაუქმება</button>
        </div>:<button type="button" className="cab-tool" disabled={busy} onClick={()=>confirm(true)}>მასალებიდან ამოღება</button>)}
      </div>
      {week?<small>პოსტზე ვიდეოს მისაბმელად შეინახე კვირის გეგმა. მონახაზის მომზადებას კალენდრიდან შეძლებ.</small>:
        !compose?<div><button type="button" className="cab-button" onClick={()=>open(true)}>პოსტის მომზადება</button></div>:
        <VideoEditor key={id} row={row} destinations={data.destinations} placement={placement} busy={busy}
          analyze={context=>void run("გუნდი ვიდეოს აფასებს…",async signal=>{
            const video=await processVideo(brand,"analyze",{id,context,consent:true},signal)
            return ()=>save({...data,videos:data.videos.map(v=>v.id===id?video:v)})
          })}
          draft={(destination,caption)=>void run("პირადი მონახაზი მზადდება…",async signal=>{
            const {href}=await request<{href:string}>(url(brand,"draft"),signal,{id,destination,caption,reviewed:true})
            const next=new URL(href,window.location.origin)
            if(next.origin!==window.location.origin||next.pathname!=="/api/meta/trial"||
              next.searchParams.get("panel")!=="channels"||next.searchParams.get("brand")!==brand||!next.searchParams.get("id"))
              throw new VideoError(failure)
            return ()=>window.location.assign(next.href)
          })}/>}
    </div>}
  </div>
}

export function OriginalVideos(props:Props){
  const heading=useId(),week=props.mode==="week"
  return <section className={"ov-library ov-stack"+(week?"":" cab-panel")} aria-labelledby={heading}>
    <div><h3 id={heading}>{week?"ვიდეო ამ პოსტისთვის":props.mode==="brand"?"ბრენდის მასალები · ვიდეოები":"პოსტი შენი ვიდეოთი"}</h3>
      <small>ატვირთული ვიდეო პირადია. კრედიტები არ ჩამოგეჭრება. გამოქვეყნებას ცალკე დადასტურება სჭირდება.</small></div>
    {props.placement&&!props.placement.videoId&&<FilmingBrief item={props.placement}/>}
    <LibraryPanel key={props.brand} {...props}/>
  </section>
}
