"use client"
import { OriginalVideos,FilmingBrief } from "./original-videos"
import { WeeklyVideoStatus } from "../weekly-video-status"
import { cabinetVideo } from "../../application/weekly-video"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import {useEffect,useState,type FormEvent} from "react"
import {shift} from "../../application/analytics/brand-overview"
import {displayDate,weekLabel} from "../../application/dashboard/model"
import {fmt,measures,networks,shortDate} from "../../lib/brand/strategy"
import {formats,supportsFormat,stages,type Placement,type Outline,type WeekScreen,type WeekEdit} from "../../lib/brand/week"
import {DiscussionPanel,ConversationHistory} from "./discussion"
import type {ConversationEntry} from "../../lib/brand/discussion"
import {Icon} from "../workspace/icons"

const days=["ორშ","სამ","ოთხ","ხუთ","პარ","შაბ","კვი"]
const link=(date:string)=>"/cabinet?tab=week&week="+date
const dates=(start:string)=>days.map((_,i)=>shift(start,i))
type Props={brandId:string;name:string;start:string;note?:string;item?:number;revision?:string}
type Mode="edit"|"refresh"|"review"
const stamp=(s:string)=>displayDate(s,{year:"numeric"})
async function request(id:string,start:string,action:Mode|"read",version="",reason="",edit?:WeekEdit,signal?:AbortSignal){
  const form=new FormData()
  for(const [key,value] of Object.entries({id,week:start,action:"weekly."+action,version,reason}))form.set(key,value)
  if(edit)form.set("edit",JSON.stringify(edit))
  const r=await fetch("/cabinet/brand",{method:"POST",body:form,cache:"no-store",signal:signal??null})
  if(!r.ok)throw Error(String(r.status))
  return await r.json() as WeekScreen
}
function message(e:unknown){
  const code=e instanceof Error?e.message:""
  return code==="409"?"გეგმა ან საწყისი მონაცემები შეიცვალა. შენახვამდე განაახლე გვერდი.":
    code==="403"?"შეამოწმე ბრენდი და გამოწერის სტატუსი.":
    code==="400"?"შეამოწმე თარიღები, არხები და შევსებული ველები. თუ ვიდეო მიაბი, გადაამოწმე, ისევ შენახულია თუ არა.":
    "მონაცემების მიღება ვერ მოხერხდა. სცადე ხელახლა."
}
function Count({items}:{items:Placement[]}){
  const ideas=new Set(items.map(p=>p.title.trim().toLowerCase())).size
  return <span className="wk-count">{ideas} თემა · {items.length} პუბლიკაცია</span>
}
function OutlineList({plan}:{plan:Outline}){
  return <div className="wk-stack"><strong>{plan.focus}</strong><Count items={plan.items}/>
    {plan.items.map((p,i)=><p key={i}>{shortDate(p.date)} · {networks[p.channel]} · {p.title}<br/><small>{p.why}</small></p>)}
    {plan.deferred.map((d,i)=><small key={i}>{d}</small>)}</div>
}
type Binding={brandId:string;locked:boolean;lock:(state:boolean)=>void;onUpdate:(view:WeekScreen,entry?:ConversationEntry)=>void}
function Calendar({view,plan,bind}:{view:WeekScreen;plan:Outline;bind:Binding}){
  const [selected,setSelected]=useState({date:"",version:view.version})
  const filter=selected.version===view.version?selected.date:""
  const select=(date:string)=>setSelected({date,version:view.version})
  const {start,thisWeek,today}=view
  const visible=plan.items.map((p,i)=>({p,i})).filter(({p})=>!filter||p.date===filter)
  return <>
    <div className="wk-line"><h2>კალენდარი</h2>
      {filter?<button className="wk-link" onClick={()=>select("")}>ყველა დღის ჩვენება</button>:<small>თბილისის დრო</small>}</div>
    <div className="wk-days">{dates(start).map((date,i)=>{
      const items=plan.items.filter(p=>p.date===date)
      return <button type="button" key={date} aria-pressed={filter===date} aria-current={date===today?"date":undefined}
        aria-label={displayDate(date)+" · "+items.length+" პუბლიკაცია"} onClick={()=>select(filter===date?"":date)}>
        <small>{days[i]}</small><b>{Number(date.slice(8))}</b>
        <span>{items.slice(0,2).map((p,k)=><i key={k} data-net={p.channel}/>)}{items.length>2?"+"+(items.length-2):""}</span>
      </button>
    })}</div>
    {visible.map(({p,i})=><div key={view.discussion?.targets[i]??i} className="dc-placement"><details className="wk-event">
      <summary><span className="wk-net" data-net={p.channel}><Icon name={p.channel}/></span>
        <span><small>{shortDate(p.date)} · {networks[p.channel]} · {formats[p.format]}</small><strong>{p.title}</strong></span>
        <span className="wk-why">რატომ ახლა? <Icon name="down"/></span>
      </summary>
      <div><p>{p.why}</p>
        {start>=thisWeek&&view.motion&&p.videoSource==="original"&&isVideoFormat(p.format)&&!p.videoId&&
          <small>ვიდეოს მისაბმელად აირჩიე „გეგმის შეცვლა“.</small>}
        {start===thisWeek&&!p.videoId&&<a href={"/cabinet?tab=content&week="+start+"&item="+i+"&revision="+view.version.slice(0,16)}>პოსტებში გახსნა →</a>}</div></details>
        {start>=thisWeek&&view.motion&&p.videoId&&<div className="wk-actions">
          <a href={"/cabinet?tab=content&week="+start+"&item="+i+"&revision="+view.version.slice(0,16)}>ვიდეოს გახსნა და პოსტის მომზადება →</a>
        </div>}
        {start>=thisWeek&&view.motion&&p.videoSource==="original"&&isVideoFormat(p.format)&&!p.videoId&&<FilmingBrief item={p}/>}
        {start>=thisWeek&&view.discussion?.targets[i]&&<DiscussionPanel<WeekScreen> {...bind} week={start} screen={view}
          target={view.discussion.targets[i]} subject={p.title+" · "+shortDate(p.date)}/>}
    </div>)}
    {!visible.length&&<p className="wk-quiet">{filter?"ამ დღეს პუბლიკაცია გეგმაში არ არის.":"ამ გეგმაში გამოქვეყნების თარიღები მითითებული არ არის."}</p>}
  </>
}
function Editor({view,brandId,mode,onClose,onSave}:{view:WeekScreen;brandId:string;mode:Mode;onClose:()=>void;onSave:(v:WeekScreen)=>void}){
  const {start,plan,proposal,available,today}=view
  const [focus,setFocus]=useState(plan!.focus),[stage,setStage]=useState(plan!.stage)
  const [items,setItems]=useState(plan!.items)
  const [busy,setBusy]=useState(false),[error,setError]=useState("")
  const [uploading,upload]=useState(false)
  const [rowKeys,keys]=useState(()=>items.map((_,i)=>String(i)))
  const change=(i:number,patch:Partial<Placement>,clip?:string)=>setItems(previous=>previous.map((p,k)=>{
    if(k!==i)return p
    const next={...p,...patch}
    if(clip!==undefined)next.videoId=clip
    if(!isVideoFormat(next.format))delete next.videoSource
    if(next.videoSource!=="original"||!next.videoId)delete next.videoId
    return next
  }))
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(uploading||busy)return
    const form=new FormData(event.currentTarget)
    setBusy(true);setError("")
    try{
      const data=await request(brandId,start,mode,view.version,String(form.get("reason")),mode==="edit"?{focus,stage,items}:undefined)
      onSave(data)
    }catch(e){setError(message(e));setBusy(false)}
  }
  return <form className="wk-stack" onSubmit={submit}>
    <fieldset disabled={busy||uploading} className="wk-stack">
      {mode==="edit"&&<>
        <label>ამ კვირის ამოცანა<textarea value={focus} onChange={e=>setFocus(e.target.value)} rows={2} required maxLength={500}/></label>
        <label>ეტაპი<select value={stage} onChange={e=>setStage(Number(e.target.value))}>
          {stages[plan!.priority].map((s,i)=><option key={s} value={i}>{s}</option>)}</select></label>
        {items.map((p,i)=>p.date<today?<small key={i}>{shortDate(p.date)} · {p.title} · თარიღი გასულია</small>:
          <div key={rowKeys[i]} className="wk-sub wk-stack">
            <div className="wk-line"><b>პუბლიკაცია {i+1}</b><button className="wk-link" type="button" onClick={()=>{setItems(items.filter((_,k)=>k!==i));keys(rowKeys.filter((_,k)=>k!==i))}}>ამოღება</button></div>
            <label>თემა<input required maxLength={240} value={p.title} onChange={e=>change(i,{title:e.target.value})}/></label>
            <div className="wk-cols">
              <label>თარიღი<select value={p.date} onChange={e=>change(i,{date:e.target.value})}>
                {dates(start).filter(d=>d>=today).map(d=><option key={d} value={d}>{shortDate(d)}</option>)}</select></label>
              <label>არხი<select value={p.channel} onChange={e=>{
                const channel=e.target.value as Placement["channel"]
                change(i,{channel,format:supportsFormat(channel,p.format)?p.format:"image"})
              }}>
                {available.map(ch=><option key={ch} value={ch}>{networks[ch]}</option>)}</select></label>
              <label>ფორმატი<select value={p.format} onChange={e=>change(i,{format:e.target.value as Placement["format"]})}>
                {Object.entries(formats).filter(([key])=>supportsFormat(p.channel,key)).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
            </div>
            {view.motion && isVideoFormat(p.format) && <label>ვიდეოს წყარო
              <select value={p.videoSource??"illustrative"} onChange={e=>change(i,{videoSource:e.target.value==="original"?"original":"illustrative"})}>
                <option value="illustrative">გუნდმა შექმნას 10-წამიანი AI ვიდეო</option>
                <option value="original">გამოვიყენოთ ნამდვილი ან მზა ვიდეო</option>
              </select>
              {p.format==="video_story"&&!view.motion.production.instagramVideoStory&&<small>ამ გვერდზე ვიდეოსთორის ავტომატური მომზადება მიუწვდომელია.</small>}
            </label>}
            {view.motion&&isVideoFormat(p.format)&&p.videoSource==="original"&&
              <OriginalVideos mode="week" brand={brandId} placement={p} onBusy={upload} onPick={id=>change(i,{},id)}/>}
            <label>რატომ გვჭირდება ეს პუბლიკაცია ახლა?<textarea required rows={2} maxLength={600} value={p.why} onChange={e=>change(i,{why:e.target.value})}/></label>
          </div>)}
        <div className="wk-line"><button type="button" className="wk-btn" disabled={!available.length}
          onClick={()=>{keys([...rowKeys,crypto.randomUUID()]);setItems([...items,{title:"",channel:available[0]!,date:start<today?today:start,format:"image",why:""}])}}>
          <Icon name="plus"/>პუბლიკაციის დამატება</button><Count items={items}/></div>
      </>}
      {mode==="refresh"&&proposal&&<><h3>ახალი რეკომენდაცია</h3><OutlineList plan={proposal}/>
        <p>დღეიდან დაგეგმილ პუბლიკაციებს ეს ვარიანტი ჩაანაცვლებს. წინა ვერსია ისტორიაში დარჩება.</p></>}
      <label>{mode==="review"?"რა გაიგეთ ამ კვირაში და რას გაითვალისწინებთ მომავალში?":"რატომ ვცვლით გეგმას და რა გავლენა ექნება ცვლილებას?"}
        <textarea required name="reason" maxLength={1200} rows={3} defaultValue={mode==="review"?view.conclusion:""}/></label>
      <div className="wk-actions"><button className="cab-button">{busy?"ინახება…":mode==="review"?"დასკვნის შენახვა":"გეგმის შენახვა"}</button>
        <button type="button" className="wk-link" onClick={onClose}>გაუქმება</button></div>
    </fieldset>
    {error&&<div role="alert">{error} <a href={link(start)}>განახლება</a></div>}
  </form>
}
function Results({view}:{view:WeekScreen}){
  return <div className="wk-stack"><h2>ბრენდის შედეგი</h2>
    <div className="wk-cols">{(["posts","views","engagement"] as const).map(k=>{
      const n=view.measurement?.[k]
      return <div key={k} className="wk-sub"><small>{measures[k]}</small><strong>{n==null?"—":fmt(n)}</strong></div>
    })}</div>
    <small>დაკავშირებული არხების ჯამი · UTC. ტირე არასრულ მონაცემს აღნიშნავს. ამ ჯამით ცალკეული პოსტის გამოქვეყნებას ვერ დავადასტურებთ.</small>
    {view.published?.length?<div className="wk-sub">
      <h3>გამოქვეყნება დადასტურებულია</h3>
      {view.published.map((p,i)=><p key={i}>{stamp(p.date)} · {networks[p.channel]} · {p.title||"პუბლიკაცია"}</p>)}
    </div>:view.plan&&!!view.plan.items.length&&<small>გეგმის ცალკეული პუბლიკაციების შესრულების დადასტურება არ გვაქვს.</small>}
    {view.assessment&&<p>{view.assessment}</p>}{view.conclusion&&<div><h3>კვირის დასკვნა</h3><p>{view.conclusion}</p></div>}
  </div>
}
export function WeekBoard({brandId,name,start,note,item,revision}:Props){
  const [view,setView]=useState<WeekScreen|null>(null),[error,setError]=useState("")
  const [locked,lock]=useState(false),[reply,announce]=useState("")
  const [mode,setMode]=useState<Mode|null>(null),[saved,setSaved]=useState(false)
  useEffect(()=>{
    const abort=new AbortController()
    request(brandId,start,"read","","",undefined,abort.signal).then(data=>{if(!abort.signal.aborted)setView(data)})
      .catch(e=>{if(!abort.signal.aborted)setError(message(e))})
    return ()=>abort.abort()
  },[brandId,start])
  const tracking=!!view?.motion?.tasks.some(t=>t.state==="pending"||t.state==="waiting"||
    (t.state==="linked"&&!["ready","unknown","failed"].includes(t.stage??"")))
  useEffect(()=>{
    if(!tracking||mode||locked||!view?.accepted)return
    const abort=new AbortController()
    const timer=setInterval(()=>{
      if(document.hidden)return
      void request(brandId,start,"read","","",undefined,abort.signal).then(next=>{
        if(!abort.signal.aborted)setView(current=>current&&current.version===next.version?{...current,...(next.motion?{motion:next.motion}:{})}:current)
      }).catch(()=>{})
    },20000)
    return ()=>{clearInterval(timer);abort.abort()}
  },[tracking,mode,locked,brandId,start,view?.accepted])
  const plan=view?.plan,current=start===view?.thisWeek,past=!!view&&start<view.thisWeek
  const pending=error?<p role="alert">{error} <a href={link(start)}>ხელახლა ცდა</a></p>:<p role="status">კვირის გეგმა იტვირთება…</p>
  if(item!==undefined){
    const p=revision===view?.version.slice(0,16)?plan?.items[item]:null
    return <div id="unda-week">{!view?pending:<div className="wk-sub">
      <a href={link(start)}>← კვირის გეგმა</a>
      {p?<><h3>{p.title}</h3><small>{shortDate(p.date)} · {networks[p.channel]} · {formats[p.format]}</small><p>{p.why}</p>
        {view.motion&&p.videoSource==="original"&&isVideoFormat(p.format)&&<OriginalVideos brand={brandId} mode="posts" placement={p}/>}
      </>:<p>მონაცემები განახლდა. ხელახლა აირჩიე პუბლიკაცია.</p>}
      <a href="/cabinet?tab=content">ყველა პოსტი →</a>
    </div>}</div>
  }
  const edit=(m:Mode)=>{setSaved(false);announce("");setMode(m)}
  const bind:Binding={brandId,locked,lock,onUpdate:(fresh,entry)=>{
    setSaved(false);setView(fresh)
    announce(!entry?"გეგმა განახლდა. გადახედე უახლეს ვერსიას.":entry.version!==fresh.version?entry.reply:"")
  }}
  const editor=view&&mode&&<Editor key={mode} view={view} brandId={brandId} mode={mode} onClose={()=>setMode(null)} onSave={v=>{setView(v);setSaved(true);setMode(null)}}/>
  const changed=view?.changes.find(c=>c.source!=="reviewed"&&!c.accepted)?.source==="edited"
  const status=past?"არქივი":view?.accepted?"დამტკიცებული გეგმა":changed?"შენახული გეგმა":plan?.strategy?"სამუშაო გეგმა":"წინასწარი გეგმა"
  const count=plan?.items.length??0
  const why=changed||view?.legacy?plan?.basis:!count?"დასაგეგმი ნაბიჯები ცალკე გვაქვს ჩამოთვლილი.":
    count===1?(plan?.deferred.length?"ჯერ პირველ საკითხზე ვკონცენტრირდებით.":"მთავარ სათქმელს ერთ პუბლიკაციაში ვაერთიანებთ, რომ მკითხველს გაგრძელების ლოდინი არ დასჭირდეს."):
    plan?.priority==="demand"?"ჯერ ადამიანს საკუთარი საჭიროების ამოცნობაში დავეხმაროთ, შემდეგ არჩევის კრიტერიუმები გავაცნოთ.":
    plan?.priority==="awareness"?"ერთსა და იმავე სათქმელს ამბით და ვიზუალური მაგალითით გავაცნობთ. დავაკვირდეთ, რომელ ფორმას მოჰყვება მეტი ინტერესი.":
    "თითოეულ პუბლიკაციას საუბარში თავისი როლი აქვს. მათ შორის დროს ვტოვებთ, რომ მკითხველმა პასუხი გაგვიზიაროს."
  return <div id="unda-week">
    <header className="wk-line"><div><h1>კვირის გეგმა</h1><span className="wk-label">{name}</span></div>
      <div className="wk-dates"><nav aria-label="კვირის არჩევა">
        {view&&start>shift(view.thisWeek,-3640)&&<a href={link(shift(start,-7))} aria-label="წინა კვირა"><Icon name="chevron" className="wk-left"/></a>}
        <strong>{weekLabel(start)}{past?", "+start.slice(0,4):""}</strong>
        {view&&start<=view.thisWeek&&<a href={link(shift(start,7))} aria-label="შემდეგი კვირა"><Icon name="chevron"/></a>}
      </nav>{view&&!current&&<a href={link(view.thisWeek)}>მიმდინარე კვირა</a>}</div>
    </header>
    {!view?pending:<>
      {reply&&<p role="status" className="wk-good">{reply}</p>}
      {saved&&<p role="status" className="wk-good">ცვლილება შენახულია.</p>}
      {plan?<section className="wk-panel wk-intro">
        <div className="wk-line"><span className="wk-label"><Icon name="target"/>კვირის ამოცანა</span><small>{status}</small></div>
        <h2>{plan.focus}</h2>
        {plan.goal&&<>
          <p><strong>გრძელვადიანი მიზანი</strong> · {plan.goal}</p>
          {plan.brief&&<p>{plan.brief}</p>}
          <div className="wk-road" aria-label="სტრატეგიის ეტაპები">{stages[plan.priority].map((s,i)=>
            <div key={s} aria-current={i===plan.stage?"step":undefined}><i/>{s}</div>)}</div>
          <div className="wk-line"><small>{changed?"გეგმაში შერჩეული ეტაპი":"ეტაპი · სამუშაო ვარაუდი"}</small><a href="/cabinet?tab=strategy">სტრატეგია →</a></div>
          {!changed&&<p>{plan.basis}</p>}
          {plan.context&&<small>{plan.context}</small>}
        </>}
        {!past&&<div className="wk-tasks">
          {!view.available.length&&<p>თარიღების შესარჩევად <a href="/cabinet?tab=connections">დააკავშირე სოციალური ანგარიში →</a></p>}
          {!view.proposal?.strategy&&<p>გეგმა წინასწარია. <a href="/cabinet?tab=strategy">გადახედე და დაამტკიცე სტრატეგია →</a></p>}
          {view.pendingChange&&!view.otherStrategy&&<p>სტრატეგიის ცვლილება განხილვის ეტაპზეა. გეგმა მოქმედ სტრატეგიას ეყრდნობა.</p>}
          {view.otherStrategy&&!!view.available.length&&<p>სტრატეგია ან არხები შეიცვალა. გადახედე ახალ რეკომენდაციას. შენახული გეგმა უცვლელია.</p>}
        </div>}
      </section>:<section className="wk-panel"><h2>ამ კვირის გეგმა არ ინახება</h2><p>ქვემოთ შეგიძლია ნახო ხელმისაწვდომი შედეგები და ჩანაწერები.</p></section>}
      {plan&&<section className="wk-panel wk-stack">
        <div className="wk-line"><h2>{count?"რატომ "+count+" პუბლიკაცია?":"პუბლიკაციები"}</h2><Count items={plan.items}/></div>
        {why&&<p>{why}</p>}
        {plan.comparison&&<small>{plan.comparison}</small>}
        {view.available.length>1&&!past&&<div className="wk-actions">{view.available.map(ch=>{
          const n=plan.items.filter(p=>p.channel===ch).length
          return <small key={ch}>{networks[ch]} · {n}{!n&&!changed&&!view.legacy&&!plan.deferred.length&&
            (ch==="linkedin"?" · ამ კვირაში ცალკე პროფესიული პუბლიკაცია არ დაგვიგეგმავს.":ch==="facebook"?" · ამჯერად იდეას ვიზუალურად ვაჩვენებთ.":" · თემას ერთი ტექსტით ვხსნით.")}</small>
        })}</div>}
        {plan.preparation&&!past&&<details><summary>რა უნდა მოვამზადოთ?</summary><p>{plan.preparation}</p>
          {plan.items.some(p=>p.format!=="text")&&<p>მოვამზადოთ შესაბამისი ვიზუალური მასალა და შევამოწმოთ გამოყენების უფლება.</p>}</details>}
        {plan.deferred.length>0&&<div className="wk-sub"><strong>გეგმის მიღმა დარჩა</strong>{plan.deferred.map((s,i)=><p key={i}>{s}</p>)}</div>}
        {!mode&&view.motion&&<WeeklyVideoStatus brand={brandId} motion={view.motion} approved={past||!!view.accepted}
          count={plan.items.filter(p=>p.date>=view.today&&cabinetVideo(p,view.motion!.production)).length}/>}
        {!past&&!mode&&<DiscussionPanel<WeekScreen> {...bind} screen={view} week={start} subject={"კვირის გეგმა · "+weekLabel(start)}
          acceptWeek={!!plan.strategy&&!view.otherStrategy&&!!view.available.length} accepted={!!view.accepted}>
          {!!view.available.length&&<div className="wk-actions">
          {!view.otherStrategy&&!view.legacy&&<button className="wk-btn" disabled={locked} onClick={()=>edit("edit")}><Icon name="edit"/>გეგმის შეცვლა</button>}
          {(view.otherStrategy||changed||view.legacy)&&<button className="wk-link" disabled={locked} onClick={()=>edit("refresh")}>რეკომენდაციის ნახვა →</button>}
          </div>}
        </DiscussionPanel>}
        {mode&&mode!=="review"&&editor}
        {!mode&&<Calendar view={view} plan={plan} bind={bind}/>}
        {!past&&<small>გეგმის შენახვა პოსტებს ავტომატურად არ აქვეყნებს.</small>}
      </section>}
      {plan?.watch&&<section className="wk-panel"><span className="wk-label"><Icon name="results"/>{past?"რას ვაკვირდებოდით":"რას დავაკვირდებით"}</span><p>{plan.watch}</p></section>}
      {past&&<section className="wk-panel wk-stack"><Results view={view}/>
        {plan&&(mode==="review"?editor:<button className="wk-btn" onClick={()=>edit("review")}>{view.conclusion?"დასკვნის განახლება":"დასკვნის დამატება"}</button>)}
      </section>}
      <ConversationHistory data={view.discussion}/>
      {!!view.changes.length&&<details className="wk-panel"><summary>გეგმის ისტორია · {view.changes.length}</summary>
        {view.changes.map((r,i)=><details className="wk-revision" key={r.id}><summary>{stamp(r.date)} · {r.source==="reviewed"?"დასკვნა":r.accepted?"დამტკიცება":i===view.changes.length-1?"პირველი ვერსია":"ცვლილება"}</summary><p>{r.reason}</p>
          {r.source!=="reviewed"&&<OutlineList plan={r.body}/>}</details>)}</details>}
      {(current||view.notes)&&<details className="wk-panel"><summary>კვირის ჩანაწერები</summary>
        {current?<form className="wk-stack" action="/cabinet/brand" method="post">
          <input type="hidden" name="id" value={brandId}/><input type="hidden" name="action" value="week"/>
          {view.notes&&view.notes!==note&&<p>{view.notes}</p>}
          <label>პირადი ჩანაწერი<textarea name="body" defaultValue={note??""} rows={4} required maxLength={8000}/></label>
          <button className="wk-btn">ჩანაწერის შენახვა</button></form>:<p>{view.notes}</p>}</details>}
      {!!view.prior.length&&<details className="wk-panel"><summary>წინა კვირები</summary><div className="wk-actions">
        {view.prior.map(d=><a key={d} href={link(d)}>{weekLabel(d)}, {d.slice(0,4)}</a>)}</div></details>}
    </>}
  </div>
}
