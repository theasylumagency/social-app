"use client"

import {Fragment,useEffect,useState,type CSSProperties} from "react"
import {useRouter} from "next/navigation"
import Link from "next/link"
import {findings,voices,type Evidence,type Source,type Finding,type AnswerKey} from "../../lib/brand/portrait"


const icons={
  web:<><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></>,
  social:<path d="M8 15H5l-3 3V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8Zm12-6h1a1 1 0 0 1 1 1v11l-4-3h-7"/>,
  team:<><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-2c0-5 14-5 14 0v2m0-16a4 4 0 0 1 0 8m3 3q3 1 3 5"/></>,
  history:<path d="M3 4v6h6M3 10a9 9 0 1 1 2 8m7-11v5l3 2"/>,
  arrow:<path d="m9 6 6 6-6 6"/>,
}
function Icon({name}:{name:keyof typeof icons}){
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>
}
const sources:Source[]=["web","social","team"]
const colors={idea:"var(--blue)",confirmed:"var(--green)",open:"var(--gold)"}
const status={idea:"ჩვენი დასკვნა",confirmed:"შენ დაადასტურე",open:"დასაზუსტებელია"}
type Tab=Source|Finding["key"]|"analysis"
type Props={siteState?:import("../../lib/brand/website").SiteState;brandId:string;name:string;notes:string;evidence:Evidence;refresh:boolean}
function Flow({selected,items,e,move}:{selected:Tab;items:Finding[];e:Evidence;move:number}){
  const insight=items.find(f=>f.key===selected)
  const all=selected==="analysis"
  return <div className="up-lines" aria-hidden="true">
    {[false,true].map(mobile=><svg key={String(mobile)} className={mobile?"up-mobile":"up-desktop"}
      viewBox={mobile?"0 0 300 126":"0 0 340 224"} preserveAspectRatio="none">
      {Array.from({length:6},(_,i)=>{
        const left=i<3,index=i%3,source=sources[index]!,item=items[index]!
        const missing=left?(index===0?!e.site:index===1?!e.accounts.length:false):item.state==="open"
        const on=left?all||selected===source||insight?.links.includes(source):
          all||selected===item.key||item.links.some(s=>s===selected)
        const hue=on?(left?"var(--up-tone)":colors[item.state]):"var(--up-wire)"
        const a=left?0:mobile?126:340,mid=mobile?63:170,origin=mobile?48+index*102:33+index*79,end=mobile?150:112
        const pt=(x:number,y:number)=>mobile?y+","+x:x+","+y
        const path=(n:number)=>"M"+pt(a,origin)+" C"+pt(a+(mid-a)*.45,origin+n*5)+" "+pt(mid-(mid-a)*.5,end+n*2.8)+" "+pt(mid,end)
        const forward=insight?!left:left
        return <g key={i} fill="none" stroke={hue}>
          {on&&!missing&&(mobile?[-1,1]:[-3,-2,-1,1,2,3]).map(n=><path key={n} d={path(n)} strokeWidth=".85" opacity={.44-Math.abs(n)*.06}/>)}
          <path d={path(0)} strokeWidth={on?1.65:1.2} strokeDasharray={missing?"4 5":undefined}/>
          <circle cx={mobile?origin:a} cy={mobile?a:origin} r={on?3.4:2.3} fill={missing?"var(--paper)":hue}/>
          {on&&move>0&&!missing&&<circle className="up-pulse" key={move} r="3.5" fill={hue} opacity="0">
            <animateMotion dur=".52s" begin={forward?"0s":".36s"} path={path(0)} keyPoints={forward?"0;1":"1;0"} keyTimes="0;1" calcMode="linear"/>
            <animate attributeName="opacity" values="0;1;1;0" dur=".52s" begin={forward?"0s":".36s"}/>
          </circle>}
        </g>
      })}
    </svg>)}
  </div>
}

function SourceDetail({selected,info,choose,items}:{selected:Tab;info:Props;choose:(id:Tab)=>void;items:Finding[]}){
  const {evidence:e,name,notes}=info
  const {accounts,site,answers}=e
  const related=items.filter(f=>f.links.some(k=>k===selected))
  return <>
    <div className="up-kicker">{selected==="analysis"?"UNDA · პროფესიული ცოდნა":"წყარო"}</div>
    {selected==="web"?<>
      <h2>{e.host||"ვებსაიტი"}</h2>
      {site&&<><p className="up-hint">{e.saved?"შენახული კვლევა":"მთავარი გვერდი"} · {e.observed}</p>
        <h3>{site.name}</h3><p>{site.description}</p>{site.topics.length>0&&<ul>{site.topics.map(t=><li key={t}>{t}</li>)}</ul>}
        <a className="cab-tool" href={site.url} target="_blank" rel="noopener noreferrer">წყაროს ნახვა ↗</a></>}
      {e.status!=="ready"&&<p className="up-note">{e.status==="absent"?(info.siteState==="building"?"ვებსაიტი მზადდება. მისამართს პროფილში დაამატებ.":info.siteState==="none"?"ბრენდს ვებსაიტი ჯერ არ აქვს. სოციალურ ქსელებში შედეგებს ახლაც დავაკვირდებით.":"პროფილში ვებსაიტის მისამართი ჯერ არ არის."):e.status==="checking"||e.status==="waiting"?
        "განახლებული ინფორმაცია მთავარი გვერდის შემოწმების შემდეგ გამოჩნდება.":e.status==="deferred"?"პროფილის მისამართი შეიცვალა. ახალ გვერდს შემდეგი გეგმური შემოწმებისას წავიკითხავთ.":e.status==="insufficient"?"მთავარ გვერდზე საკმარისი ტექსტი ვერ ვიპოვეთ.":"მთავარი გვერდის წაკითხვა ვერ მოხერხდა."}</p>}
      {!site&&<a className="cab-tool" href="#profile" onClick={()=>document.getElementById("profile")?.setAttribute("open","")}>პროფილის ნახვა →</a>}
    </>:selected==="social"?<>
      <h2>სოციალური ანგარიშები</h2>
      {accounts.map(({channel,name:n},i)=><p key={i}>{channel} · {n}</p>)}
      <p className="up-note">{accounts.length?"ამ ეტაპზე ვადარებთ სახელებს. პოსტებისა და კომენტარების ტექსტები ჯერ არ შეგვისწავლია.":"ბრენდთან სოციალური ანგარიში ჯერ არ არის დაკავშირებული."}</p>
      <Link className="cab-tool" href="/cabinet?tab=connections">კავშირების მართვა →</Link>
    </>:selected==="team"?<>
      <h2>{name}</h2>{notes&&<p>{notes}</p>}
      {answers.topic&&<p className="up-note">პოსტის თემა · {answers.topic.value}</p>}
      {answers.voice&&<p className="up-note">მიმართვა · {voices[answers.voice.value as keyof typeof voices]}</p>}
      <a className="cab-tool" href="#profile" onClick={()=>document.getElementById("profile")?.setAttribute("open","")}>პროფილის ნახვა →</a>
    </>:<>
      <h2>როგორ ვაკავშირებთ წყაროებს?</h2>
      <div className="up-split"><div><h3>ამოცნობა</h3><p>პროფილის სახელს ვადარებთ ვებსაიტისა და სოციალური გვერდების სახელებს. განსხვავებული სახელების შემთხვევაში ვთავაზობთ მათ ერთად წარდგენას.</p></div>
        <div><h3>თემა და მიმართვა</h3><p>ვებსაიტის სათაური თემის იდეას გვაძლევს. შენ მიერ არჩეულ თემასა და მიმართვის ფორმას პოსტის მაგალითში ვიყენებთ.</p></div></div>
    </>}
    {related.length>0&&<div className="up-answer">{related.map(f=><button className="up-action" key={f.key} onClick={()=>choose(f.key)}>{f.name} →</button>)}</div>}
  </>
}

function Clarify({item,info,onSaved}:{item:Finding;info:Props;onSaved:(data:Evidence)=>void}){
  const key=item.key as AnswerKey
  const current=info.evidence.answers[key]
  const [edit,setEdit]=useState(!current&&item.state==="open"),[busy,setBusy]=useState(false),[error,setError]=useState("")
  const [later,setLater]=useState(false)
  async function save(value:string){
    if(busy)return
    setBusy(true);setError("")
    try {
      const response=await fetch("/cabinet/brand",{method:"POST",headers:{"Accept":"application/json"},
        body:new URLSearchParams({action:"answer",id:info.brandId,key,version:current?.version??"",value})})
      if(!response.ok){setError(response.status===409?"გვერდი შეიცვალა ან წვდომა დასრულდა. განაახლე გვერდი და გადაამოწმე პასუხი.":"პასუხი ვერ შევინახეთ. შეამოწმე მონაცემები და სცადე ხელახლა.");return}
      const result=await response.json() as Evidence
      if(!result.answers[key])throw Error()
      setEdit(false);onSaved(result)
    }catch{setError("პასუხის შენახვა ვერ დადასტურდა. განაახლე გვერდი.")}
    finally{setBusy(false)}
  }
  if(!edit||later)return <div className="up-answer"><button className="up-action" onClick={()=>{setEdit(true);setLater(false)}}>{current?"პასუხის შეცვლა":"დაზუსტება"}</button></div>
  return <>
    <form className="up-answer" onSubmit={ev=>{ev.preventDefault();if(key==="topic")void save(String(new FormData(ev.currentTarget).get("topic")??""))}}>
      {key==="topic"?<>
        <label>პოსტის თემა<input name="topic" required minLength={3} maxLength={180} defaultValue={current?.value??(item.state==="idea"?item.title.slice(1,-1):"")}/></label>
        <button className="up-action strong" type="submit" disabled={busy}>შენახვა</button>
      </>:Object.entries(voices).map(([v,label])=><button type="button" className="up-action" key={v} aria-pressed={current?.value===v} onClick={()=>void save(v)} disabled={busy}>{label}</button>)}
      <button className="up-action up-text" type="button" disabled={busy} onClick={()=>{setError("");setLater(true)}}>{current?"გაუქმება":"მოგვიანებით"}</button>
    </form>
    {error&&<p role="alert">{error}</p>}{busy&&<p role="status">ინახება…</p>}
  </>
}

export function Portrait(props:Props){
  const [selected,setSelected]=useState<Tab>("identity"),[log,setLog]=useState(false),[move,setMove]=useState(0)
  const [updated,setUpdated]=useState<Evidence|null>(null)
  const e=updated??props.evidence
  const info={...props,evidence:e}
  const items=findings(props.name,e)
  const f=items.find(i=>i.key===selected)
  function choose(id:Tab){setSelected(id);setMove(n=>n+1)}
  const router=useRouter()
  useEffect(()=>{
    if(!props.refresh)return
    const timer=setTimeout(()=>router.refresh(),10500)
    return ()=>clearTimeout(timer)
  },[props.refresh,router])
  const replies=Number(!!e.answers.voice)+Number(!!e.answers.topic)
  const names=[["ვებსაიტი",e.site?"მთავარი გვერდი":e.status==="absent"?(props.siteState==="building"?"მზადდება":props.siteState==="none"?"ჯერ არ აქვს":"მისამართი უცნობია"):e.status==="deferred"?"დაგეგმილია":e.status==="waiting"||e.status==="checking"?"მოწმდება":"ვერ წავიკითხეთ"],
    [e.accounts.length===1?e.accounts[0]!.channel:"სოციალური",e.accounts.length?e.accounts.length+" ანგარიში":"კავშირი არ არის"],
    ["გუნდი",replies?replies+" პასუხი":"პროფილი"]]
  return <div id="unda-portrait" style={{"--up-tone":colors[f?.state??"idea"]} as CSSProperties}>
    <div className="up-heading"><div><h1>ბრენდი</h1><p>{props.name}</p></div>
      <button type="button" className="up-history-btn" aria-expanded={log} aria-controls="up-changes" onClick={()=>setLog(!log)}><Icon name="history"/>რა შეიცვალა?</button></div>
    <section id="up-changes" hidden={!log} className="up-history" aria-label="ცვლილებები">
      {e.history.map((h,i)=><div key={i} className="up-entry"><time>{h.date}</time><div>{h.text}</div></div>)}
    </section>
    <section className="up-board" aria-label="ბრენდის წყაროები და მიგნებები">
      <div className="up-diagram">
        <div className="up-labels"><span>რას დავეყრდენით</span><span>რა გავიგეთ</span></div>
        <div className="up-map">
          <div className="up-group" role="group" aria-label="წყაროები">
            {sources.map((key,i)=><button key={key} className="up-node up-source" aria-pressed={selected===key}
              data-missing={i===0?!e.site:i===1?!e.accounts.length:false}
              data-linked={selected==="analysis"||f?.links.includes(key)?"yes":"no"} onClick={()=>choose(key)}>
              <span className="up-icon"><Icon name={key}/></span>
              <span><span className="up-main">{names[i]![0]}</span><span className="up-sub">{names[i]![1]}</span></span>
            </button>)}
          </div>
          <Flow key={move} selected={selected} items={items} e={e} move={move}/>
          <button className="up-hub" aria-pressed={selected==="analysis"} onClick={()=>choose("analysis")} aria-label="UNDA-ს პროფესიული ცოდნა">
            <span className="up-symbol"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="M7 24Q18 8 32 19T57 14M7 37Q18 21 32 32T57 27M7 50Q18 34 32 45T57 40" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round"/></svg></span>
            <span className="up-byline">დარგის ცოდნა ⓘ</span><b>დარგის ცოდნა</b>
          </button>
          <div className="up-group" role="group" aria-label="მიგნებები">
            {items.map(item=><button key={item.key} className={"up-node up-target"+(item.state==="open"?" up-open":"")}
              aria-pressed={selected===item.key} style={{"--item-color":colors[item.state]} as CSSProperties}
              data-linked={selected==="analysis"||item.links.some(s=>s===selected)?"yes":"no"} onClick={()=>choose(item.key)}>
              <span><span className="up-main"><span className="up-wide">{item.name}</span><span className="up-narrow">{item.short}</span></span>
                <span className="up-sub"><span className="up-wide">{item.state==="open"?"1 კითხვა":status[item.state]}</span>
                <span className="up-narrow">{{idea:"დასკვნა",confirmed:"დასტური",open:"კითხვა"}[item.state]}</span></span></span>
              <Icon name="arrow"/>
            </button>)}
          </div>
        </div>
      </div>
      <div className="up-detail" aria-live="polite">
        {f?<Fragment key={f.key}>
          <div className="up-kicker">{status[f.state]} · {f.name}</div>
          <h2>{f.title}</h2>
          <div className="up-split">
            <div><h3>{f.state==="open"?"რატომ გეკითხებით":"რის საფუძველზე"}</h3><p>{f.why}</p></div>
            <div><h3>{f.key==="identity"?"წარდგენის მაგალითი":"პოსტის მაგალითი"}</h3><p>{f.sample}</p></div>
          </div>
          {f.key!=="identity"&&<Clarify item={f} info={info} onSaved={data=>{setUpdated(data);choose(f.key);router.refresh()}}/>}
        </Fragment>:<SourceDetail selected={selected} info={info} choose={choose} items={items}/>}
      </div>
    </section>
  </div>
}
