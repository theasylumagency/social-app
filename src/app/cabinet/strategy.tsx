"use client"
import {DiscussionPanel,ConversationHistory} from "./discussion"
import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"
import { shift } from "../../application/analytics/brand-overview"
import { displayDate } from "../../application/dashboard/model"
import { comparison, fmt, historyFact, measures, networks, priorities, rule, shortDate,
  type Entry, type Frame, type Plan, type StrategyScreen } from "../../lib/brand/strategy"
import { Icon } from "../workspace/icons"

type Measure=keyof typeof measures
const labels={approved:"დამტკიცებულია",proposal:"შენიშვნა",kept:"უცვლელად დავტოვეთ",review:"შეფასება",
  continue:"სტრატეგიას ვაგრძელებთ",watch:"შედეგებს ვაკვირდებით",change:"ცვლილებას გთავაზობთ",baseline:"მონაცემებს ვაგროვებთ"}
const formats={series:"დაკავშირებული პოსტების სერია",single:"დამოუკიდებელი პოსტები"}
const messages={
  access:"ზოგიერთი ანგარიშის სტატისტიკაზე წვდომა შეზღუდულია.",
  limit:"სტატისტიკის განახლება დროებით შეჩერდა.",
  pending:"სტატისტიკის მიღება ჯერ არ ჩართულა.",
  unavailable:"სტატისტიკის წაკითხვა ვერ მოხერხდა.",
  disconnected:"სოციალური ანგარიში ჯერ არ არის დაკავშირებული.",
  ready:""
}
const stamp=(s:string)=>displayDate(s,{year:"numeric"})
function Graph({frame,plan,limit,original=false}:{frame:Frame;plan:Plan;limit:number|null;original?:boolean}){
  const [signal,select]=useState<Measure>(plan.signal)
  const [channel,setChannel]=useState("")
  const group=frame.byChannel.find(c=>c.channel===channel)
  const weeks=group?.weeks??frame.weeks
  const [index,pick]=useState(7)
  const current=weeks[index]!,end=weeks[7]!.date,start=shift(weeks[0]!.date,-6)
  const values=weeks.map(w=>w[signal])
  const line=!group&&signal===plan.signal?limit:null
  const max=Math.max(...values.map(n=>n??0),line??0,1)
  const height=(n:number)=>n*84/max+"%"
  const compact=(n:number)=>n<10000?fmt(n):new Intl.NumberFormat("en",{notation:"compact",maximumFractionDigits:1}).format(n)
  const value=(n:number|null)=>n===null?"—":fmt(n)
  const none=values.every(v=>v===null)
  const missing=values.includes(null)
  const year=start.slice(0,4)!==end.slice(0,4)
  const status=messages[frame.status]
  return <section className="st-report" aria-label="ისტორიული დინამიკა">
    <div className="st-row">
      <h3>ბოლო 8 სრული კვირა</h3>
      {frame.channels.length>1?<label className="st-source">არხი
        <select value={channel} onChange={ev=>setChannel(ev.target.value)}>
          <option value="">ყველა</option>{frame.channels.map(ch=><option key={ch} value={ch}>{networks[ch]}</option>)}
        </select></label>:<span className="st-meta">{frame.channels.map(ch=>networks[ch]).join(" · ")}</span>}
    </div>
    <div className="st-row st-series">
      <div role="group" aria-label="მაჩვენებელი" className="st-tabs">
        {(Object.keys(measures) as Measure[]).map(m=><button type="button" key={m} aria-pressed={signal===m} onClick={()=>select(m)}>{measures[m]}</button>)}
      </div>
      {line!==null&&<span className="st-key">ზღვარი · {fmt(line)}</span>}
    </div>
    {status&&!group&&<p className="st-info">{status} {!original&&["access","disconnected"].includes(frame.status)&&<Link href="/cabinet?tab=connections">კავშირები →</Link>}</p>}
    {none?<p className="st-info">{!status||group?"არჩეული მაჩვენებლის სრული კვირა ჯერ არ გვაქვს. ":""}{shortDate(start)}{year?" "+start.slice(0,4):""} – {stamp(end)}</p>:
      <>
        <div className="st-bars" role="group" aria-label={measures[signal]+" კვირების მიხედვით"}>
          {line!==null&&<div aria-hidden="true" className="st-line" style={{bottom:height(line)}}/>}
          {weeks.map((w,i)=>{
            const v=w[signal]
            return <button key={w.date} type="button" aria-pressed={i===index} aria-label={stamp(w.date)+" · "+(v===null?"უცნობია":fmt(v))} onClick={()=>pick(i)}>
              <span className="st-bar" data-state={v===null?"gap":v===0?"zero":"known"} style={{height:height(v??0)}}>
                <span className="st-number">{v===null?"—":compact(v)}</span>
              </span>
            </button>
          })}
        </div>
        <div className="st-row st-captions"><span>{shortDate(start)}{year?" "+start.slice(0,4):""}</span><span>{stamp(end)}</span></div>
        <p className="st-reading" aria-live="polite">{shortDate(shift(current.date,-6))} – {stamp(current.date)} · {measures[signal]} <strong>{value(current[signal])}</strong></p>
        <p className="st-meta">{comparison(weeks,signal)} {missing&&"ტირე არასრულ ან უცნობ მონაცემს აღნიშნავს."}</p>
      </>}
    {!original&&frame.status!=="disconnected"&&<Link className="st-more" href={"/cabinet?tab=results&from="+start+"&to="+end}>შედეგები დღეების მიხედვით →</Link>}
  </section>
}

function Steps({plan}:{plan:Plan}){
  return <div className="st-method">
    <div className="st-steps">{plan.path.map((step,i)=><div key={i}><span>{i+1}</span><h3>{["თემა","ფორმატი","შემდეგი ნაბიჯი"][i]}</h3><p>{step}</p></div>)}</div>
    {plan.roles.length>0?<div className="st-roles">{plan.roles.map(r=><div key={r.channel}>
      <span><Icon name={r.channel}/>{networks[r.channel]}</span><p>{r.reason}</p></div>)}</div>:
      <p className="st-info">ანგარიშის დაკავშირების შემდეგ შესაბამისი არხის როლსაც განვსაზღვრავთ.</p>}
  </div>
}

function Ledger({entries}:{entries:Entry[]}){
  const [chosen,choose]=useState(entries[0]!.id)
  const [more,expand]=useState(false)
  const item=entries.find(r=>r.id===chosen)??entries[0]!
  const evaluation=item.assessment
  return <section className="st-ledger">
    <div className="st-rail">
      <h3>გადაწყვეტილებების ისტორია</h3>
      <div className="st-timeline" role="group" aria-label="შეფასებები და გადაწყვეტილებები">
        {entries.slice(0,more?entries.length:5).map(r=><button type="button" key={r.id} onClick={()=>choose(r.id)}
          data-tone={r.assessment?.state??r.kind} aria-pressed={r.id===item.id}>
          <time dateTime={r.date}>{stamp(r.date)}</time>
          <span>{labels[r.assessment?.state??r.kind]}</span>
        </button>)}
      </div>
      {entries.length>5&&<button className="st-link" type="button" onClick={()=>{expand(!more);if(more)choose(entries[0]!.id)}}>{more?"შეკეცვა":"სრული ისტორია · "+entries.length}</button>}
    </div>
    <article className="st-block" key={item.id} aria-live="polite">
      <div className="st-row"><strong className="st-state" data-tone={evaluation?.state??item.kind}>{labels[evaluation?.state??item.kind]}</strong><time>{stamp(item.date)}</time></div>
      <h2>{evaluation?.title??item.plan.objective}</h2>
      <p>{evaluation?.why??item.reason}</p>
      {evaluation?<div className="st-pair">
        <div><h3>შემდეგი ნაბიჯი</h3><p>{evaluation.next}</p></div>
        <div><h3>გადახედვა</h3><p>{evaluation.check}</p></div>
      </div>:<details><summary>სტრატეგიის ეს ვერსია</summary>
        <p>{item.plan.brief}</p><Steps plan={item.plan}/>
      </details>}
      <details open={!!evaluation}><summary>მონაცემები გადაწყვეტილების დროს</summary>
        <Graph frame={item.frame} plan={item.plan} limit={evaluation?.threshold??item.plan.threshold} original/>
        <p>{rule(evaluation?.threshold??item.plan.threshold)}</p>
      </details>
    </article>
  </section>
}
async function request(brand:string,action:string,version:string,form=new FormData(),signal?:AbortSignal){
  form.set("action","strategy."+action);form.set("id",brand);form.set("version",version)
  const response=await fetch("/cabinet/brand",{method:"POST",body:form,cache:"no-store",signal:signal??null})
  if(!response.ok)throw Error(String(response.status))
  return await response.json() as StrategyScreen
}
function errorText(error:unknown){
  const code=error instanceof Error?error.message:""
  if(code==="409")return "მონაცემები შეიცვალა. გადაწყვეტილების მიღებამდე განაახლე გვერდი."
  if(code==="400")return "შენიშვნა უნდა შეიცავდეს 3-დან 1200 სიმბოლომდე."
  if(code==="401"||code==="403")return "ბრენდზე წვდომა ვერ დადასტურდა. განაახლე გვერდი და შეამოწმე გამოწერა."
  return "მოთხოვნა ვერ დადასტურდა. განაახლე გვერდი და გადაამოწმე ჩანაწერები."
}
export function Strategy({brandId,name}:{brandId:string;name:string}){
  const [data,setData]=useState<StrategyScreen|null>(null)
  const [mode,edit]=useState<"revise"|"keep"|null>(null)
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("")
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    request(brandId,"read","",new FormData(),controller.signal).then(v=>{
      if(!controller.signal.aborted){setData(v);setError("");edit(null)}
    }).catch(err=>{if(!controller.signal.aborted)setError(errorText(err))})
    return ()=>controller.abort()
  },[brandId,attempt])
  const failure=error&&<p className="st-error" role="alert">{error} <button type="button" className="st-link" onClick={()=>retry(attempt+1)}>განახლება</button></p>
  const title=<div className="st-title"><h1>სტრატეგია</h1><p>{name}</p></div>
  if(!data)return <div id="unda-strategy">{title}{failure||<div role="status" className="st-block">ბრენდის ისტორიას ვამოწმებთ…</div>}</div>
  const {current,draft,frame,archive,previous,warning,version}=data
  const plan=draft??current!.plan
  const latest=archive.find(r=>r.kind==="review"&&current&&BigInt(r.id)>BigInt(current.id))
  const limit=draft?plan.threshold:latest?.assessment?.threshold??plan.threshold
  async function act(action:string,form?:FormData){
    if(busy)return
    setBusy(true);setError("");setNotice("")
    try{
      const fresh=await request(brandId,action,version,form)
      setData(fresh);edit(null)
      setNotice(action==="approve"?"სტრატეგია დამტკიცებულია.":action==="keep"?"გადაწყვეტილება შენახულია.":"შენიშვნა შენახულია. გადაამოწმე განახლებული წინადადება.")
    }catch(err){setError(errorText(err))}finally{setBusy(false)}
  }
  function submit(ev:FormEvent<HTMLFormElement>){
    ev.preventDefault()
    if(mode)void act(mode,new FormData(ev.currentTarget))
  }
  return <div id="unda-strategy">
    {title}
    {notice&&<p role="status" className="st-success">{notice}</p>}
    {current&&draft&&<details className="st-block st-active"><summary>მოქმედი სტრატეგია · {stamp(current.date)}</summary>
      <h2>{current.plan.objective}</h2><p>{current.plan.brief}</p><Steps plan={current.plan}/><p>{rule(current.plan.threshold)}</p>
    </details>}
    <section className="st-block st-summary">
      <div className="st-row">
        <strong className="st-state" data-tone={draft?"proposal":"approved"}>{draft?current?"ცვლილების წინადადება":"შემოთავაზებული სტრატეგია":"მოქმედი სტრატეგია"}</strong>
        <span className="st-meta">{priorities[plan.priority]}</span>
      </div>
      <h2>{plan.objective}</h2>
      {draft&&frame.status==="ready"&&<p className="st-proof">{historyFact(frame)}</p>}
      {current&&draft&&<p className="st-info">დამტკიცებამდე მოქმედი სტრატეგია ძალაში რჩება.</p>}
      {warning&&warning!==plan.brief&&<p>{warning}</p>}
      {plan.brief&&<p className="st-brief">შენი პრიორიტეტი ან შენიშვნა · {plan.brief}</p>}
      {draft||!latest?<p>{plan.rationale}</p>:<div className="st-check"><strong className="st-state" data-tone={latest.assessment!.state}>{labels[latest.assessment!.state]} · {stamp(latest.date)}</strong><p>{latest.assessment!.why}</p></div>}
      <details open={!current}><summary>როგორ მივაღწევთ მიზანს</summary><Steps plan={plan}/></details>
      <details><summary>როგორ შევაფასებთ პროგრესს</summary>
        <p>პირველ რვა სრულ კვირას ორ თანაბარ პერიოდად შევადარებთ. მთავარი მაჩვენებელი · {measures[plan.signal]}. ყოველ კვირას შევადარებთ ბოლო ოთხ კვირას წინა ოთხთან. {plan.signal==="views"?"განმეორებითი ნახვებიც ითვლება.":"ვაკვირდებით რეაქციებს, კომენტარებს და გაზიარებებს."}</p>
        <p>{rule(limit)}</p>
      </details>
      {draft&&<div className="st-measure">
        <Icon name="target"/><span>{measures[plan.signal]} · {limit===null?"ზღვარს სრული მონაცემების დაგროვების შემდეგ განვსაზღვრავთ.":"გადახედვის ზღვარი კვირაში — "+fmt(limit)+". გადახედვა სამი სუსტი კვირის შემდეგ, თუ სამივეში გამოქვეყნდა პოსტი."}</span>
      </div>}
      <div className="st-actions" aria-busy={busy}>
        {!mode?<DiscussionPanel<StrategyScreen> brandId={brandId} screen={data} subject={draft?"სტრატეგიის წინადადება":"მოქმედი სტრატეგია"}
          locked={busy} lock={setBusy} onUpdate={(fresh,row)=>{setData(fresh);setNotice(row?"":"სტრატეგია განახლდა. გადახედე მოქმედ ვერსიას.");setError("")}}
          primary={draft&&<button type="button" className="cab-button" disabled={busy} onClick={()=>void act("approve")}>ვეთანხმები <Icon name="check"/></button>}>
          <button type="button" disabled={busy} className="st-button" onClick={()=>edit("revise")}>ხელით შეცვლა</button>
          {current&&<Link href="/cabinet?tab=week" className="st-link">კვირის გეგმა →</Link>}
          {draft&&current&&<button className="st-link" disabled={busy} onClick={()=>edit("keep")}>მოქმედი დავტოვოთ</button>}
        </DiscussionPanel>:<form key={mode} onSubmit={submit}>
          {mode==="revise"&&<div className="st-pair">
            <label>რა არის ახლა მთავარი კომპანიისთვის?
              <select name="priority" defaultValue={plan.priority}>{Object.entries(priorities).map(([k,n])=><option key={k} value={k}>{n}</option>)}</select>
            </label>
            <label>როგორ მივაწოდოთ მასალა?
              <select name="format" defaultValue={plan.format}>{Object.entries(formats).map(([k,n])=><option key={k} value={k}>{n}</option>)}</select>
            </label>
          </div>}
          <label>{mode==="keep"?"რატომ ვტოვებთ მოქმედ მიმართულებას?":"რას უნდა ვითვალისწინებდეთ?"}
            <textarea name="reason" rows={3} defaultValue={mode==="revise"?plan.brief:""} required minLength={3} maxLength={1200}/>
          </label>
          <div className="st-actions"><button className="cab-button" disabled={busy}>{mode==="revise"?"წინადადების განახლება":"გადაწყვეტილების შენახვა"}</button>
            <button type="button" className="st-link" disabled={busy} onClick={()=>edit(null)}>გაუქმება</button></div>
        </form>}
        {busy&&<span role="status">ინახება…</span>}
      </div>
      {failure}
    </section>
    <div className="st-block">
      <div className="st-row"><span className="st-label">ბრენდის ისტორია</span><span className="st-meta">ორშაბათი – კვირა · UTC</span></div>
      {!draft&&frame.status==="ready"&&<h2 className="st-fact">{historyFact(frame)}</h2>}
      <Graph key={plan.signal+version} frame={frame} plan={plan} limit={limit}/>
    </div>
    <ConversationHistory data={data.discussion}/>
    {archive.length>0&&<Ledger entries={archive} key={archive[0]!.id}/>}
    {previous.length>0&&<details className="st-block"><summary>ადრინდელი ჩანაწერები · {previous.length}</summary>
      {previous.map((p,i)=><div className="st-prior" key={i}><div className="st-row"><strong>{p.label}</strong><time>{stamp(p.date)}</time></div><p>{p.body}</p></div>)}
    </details>}
  </div>
}
