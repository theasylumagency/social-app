"use client"

import {useEffect,useId,useState} from "react"
import {displayDate} from "../../application/dashboard/model"
import type {Stats} from "../../lib/brand/ga-client"

type Props={brandId:string;from:string;to:string;host:string}
type Result=Stats|"access"|"retry"|null
const labels=[
  ["social","ვიზიტები სოციალური ქსელებიდან"],
  ["sessions","სულ ვიზიტები"],
  ["engaged","ჩართული სესიები"],
  ["leads","განაცხადები"],
  ["purchases","შესყიდვები"]
] as const
const fmt=new Intl.NumberFormat("ka-GE")

function validStats(value:unknown):value is Stats{
  if(!value||typeof value!=="object")return false
  const data=value as Record<string,unknown>
  return typeof data.partial==="boolean"&&labels.every(([key])=>{
    const n=data[key]
    return n===null||(typeof n==="number"&&Number.isSafeInteger(n)&&n>=0)
  })
}

function WebsiteStats({report}:{report:Stats}){
  const partial=report.partial||labels.some(([key])=>report[key]===null)
  return <>
    <dl className="ga-values">{labels.map(([key,label])=>{
      const value=report[key]
      return <div key={key}>
        <dt>{label}</dt>
        <dd>{value===null?<span aria-label="მონაცემი მიუწვდომელია">—</span>:fmt.format(value)}</dd>
      </div>
    })}</dl>
    <div className="ga-notes">
      <p>სოციალური ქსელებიდან ვიზიტები მოიცავს ჩვეულებრივ და სარეკლამო ბმულებს. დანარჩენი მაჩვენებლები მთელ საიტს ეხება.</p>
      {partial&&<p>„—“ ნიშნავს, რომ ამ პერიოდის მონაცემი მიუწვდომელია. მიზეზი შეიძლება იყოს აღრიცხვის პარამეტრი ან წვდომის შეზღუდვა.</p>}
    </div>
    <details>
      <summary>როგორ ვითვლით შედეგებს?</summary>
      <p>ერთი ვიზიტი ერთი სესიაა. ჩართულობის შესაფასებლად Google Analytics ითვალისწინებს ვიზიტის ხანგრძლივობას, ნანახი გვერდების რაოდენობასა და მნიშვნელოვან მოქმედებებს.</p>
      <p>განაცხადებისა და შესყიდვების რაოდენობა აჩვენებს, რამდენჯერ აღირიცხა შესაბამისი მოქმედება ყველა წყაროდან. ცალკეული პოსტის გავლენას ამ ჯამით ვერ დავადასტურებთ.</p>
      <p>ვებსაიტის დღეები Google Analytics-ში მითითებული დროის სარტყლით ითვლება. სოციალური ქსელების ანგარიშში დღეებს UTC-ით ვითვლით.</p>
    </details>
  </>
}

function PeriodReport({brandId,from,to,host}:Props){
  const heading=useId()
  const [report,setReport]=useState<Result>(null)
  const [attempt,setAttempt]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    async function read():Promise<Result>{
      const body=new FormData()
      body.set("action","ga.report")
      body.set("id",brandId)
      body.set("from",from)
      body.set("to",to)
      const response=await fetch("/cabinet/brand",{method:"POST",body,signal:controller.signal,cache:"no-store"})
      if(response.status===403||response.status===409)return "access"
      if(!response.ok)return "retry"
      const data:unknown=await response.json()
      return validStats(data)?data:"retry"
    }
    void read().catch(()=>"retry" as const).then(result=>{
      if(!controller.signal.aborted)setReport(result)
    })
    return ()=>controller.abort()
  },[brandId,from,to,attempt])

  return <section className="ga-report" aria-labelledby={heading}>
    <header>
      <div><h2 id={heading}>ვებსაიტის შედეგები</h2><span>{host} · Google Analytics</span></div>
      <span>{from!==to&&<><time dateTime={from}>{displayDate(from,from.slice(0,4)===to.slice(0,4)?{}:{year:"numeric"})}</time> – </>}
        <time dateTime={to}>{displayDate(to,{year:"numeric"})}</time></span>
    </header>
    <div className="ga-body" aria-live="polite" aria-busy={report===null}>
      {report===null?<p>ვებსაიტის მონაცემები იტვირთება…</p>:report==="access"?
        <p>Google Analytics-ზე წვდომა დასადასტურებელია. <a href="/cabinet?tab=connections#website">კავშირის შემოწმება →</a></p>:
        report==="retry"?<p>ვებსაიტის მონაცემების მიღება ვერ მოხერხდა. <button type="button" className="cab-tool"
          onClick={()=>{setReport(null);setAttempt(n=>n+1)}}>ხელახლა ცდა</button></p>:
        <WebsiteStats report={report}/>}
    </div>
  </section>
}

export function GAReport({brandId,from,to,host}:Props){
  // Reset before painting a different brand, host or date range, even if a
  // previous request is still in flight or we return to an earlier selection.
  return <PeriodReport key={JSON.stringify([brandId,host,from,to])} {...{brandId,host,from,to}}/>
}
