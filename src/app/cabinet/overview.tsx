"use client"

import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import {GAReport} from "./ga-report"
import Link from "next/link"
import { useEffect, useState, useRef, type ReactNode } from "react"
import { days, shift, validPeriod, keys, sum, windowData, type Metric, type Amount,
  type Point, type Report, type Channel } from "../../application/analytics/brand-overview"
import { Icon } from "../workspace/icons"

type Period={from:string;to:string}
const labels={posts:"გამოქვეყნდა",views:"ნახვები",engagement:"ჩართულობა",followers:"გამომწერები"}
const titles={...labels,posts:"გამოქვეყნებული პოსტები",followers:"გამომწერთა რაოდენობის ცვლილება"}
const notes={
  posts:"თითოეულ ქსელში გამოქვეყნებული პოსტი ცალ-ცალკე ითვლება.",
  views:"ერთი ადამიანის რამდენიმე ნახვაც ითვლება.",
  engagement:"რეაქციები, კომენტარები, გაზიარებები და ქსელის მიერ აღრიცხული სხვა მოქმედებები.",
  followers:"რამდენით შეიცვალა გამომწერთა რაოდენობა."
}
const networks=SOCIAL_CHANNEL_NAMES
const months=["იანვარი","თებერვალი","მარტი","აპრილი","მაისი","ივნისი","ივლისი","აგვისტო","სექტემბერი","ოქტომბერი","ნოემბერი","დეკემბერი"]
const short=["იან","თებ","მარ","აპრ","მაი","ივნ","ივლ","აგვ","სექ","ოქტ","ნოე","დეკ"]
const fmt=new Intl.NumberFormat("ka-GE",{maximumFractionDigits:1})
const number=(n:number)=>fmt.format(n)
const label=(s:string)=>Number(s.slice(8))+" "+short[Number(s.slice(5,7))-1]
function period(a:string,b:string){
  const same=a.slice(0,7)===b.slice(0,7)
  const start=same?Number(a.slice(8)):label(a)+(a.slice(0,4)===b.slice(0,4)?"":" "+a.slice(0,4))
  return (a===b?"":start+" – ")+Number(b.slice(8))+" "+months[Number(b.slice(5,7))-1]+", "+b.slice(0,4)
}
function amount(n:Amount,k:Metric){
  if(n===null)return "—"
  return (k==="followers"&&n>0?"+":"")+number(n)+(k==="posts"?" პოსტი":"")
}
function Delta({now,before,k}:{now:Amount;before:Amount;k:Metric}){
  if(now===null)return <span className="ov-move">{({posts:"პოსტების რაოდენობა",views:"კონტენტის ნახვები",engagement:"აუდიტორიის აქტივობა",followers:"პერიოდის ცვლილება"})[k]}</span>
  if(before===null)return <span className="ov-move">წინა პერიოდი · —</span>
  const diff=now-before
  const percent=before>0&&(k==="views"||k==="engagement")
  const value=percent?number(100*Math.abs(diff)/before)+"%":number(Math.abs(diff))
  return <span className="ov-move"><b className={diff===0?"":diff>0?"ov-up":"ov-down"}>
    {diff===0?"უცვლელი":(diff>0?"↑ ":"↓ ")+value}</b> <span>წინა · {amount(before,k)}</span></span>
}

function Chart({k,current,previous,empty,retry}:{k:Metric;current:Point[];previous:Point[];empty:ReactNode;retry?:ReactNode}){
  const ref=useRef<HTMLDivElement>(null)
  const [width,setWidth]=useState(650)
  const [selected,setSelected]=useState<number|null>(null)
  useEffect(()=>{
    const node=ref.current
    if(!node||typeof ResizeObserver==="undefined")return
    const ob=new ResizeObserver(([box])=>{if(box)setWidth(box.contentRect.width)})
    ob.observe(node)
    return ()=>ob.disconnect()
  },[])
  const cols=Math.max(4,Math.min(30,Math.floor((width-65)/30)))
  const stride=Math.ceil(current.length/cols)
  const gather=(set:Point[],i:number)=>{
    const group=set.slice(i,i+stride)
    const first=label(group[0]!.date)
    const last=label(group[group.length-1]!.date)
    return {date:first===last?first:first+" – "+last,first,value:sum(group.map(p=>p[k]))}
  }
  const bins=Array.from({length:Math.ceil(current.length/stride)},(_,i)=>({
    a:gather(current,i*stride),b:gather(previous,i*stride)
  }))
  const values=bins.flatMap(({a,b})=>[a.value,b.value]).filter(v=>v!==null)
  const max=Math.max(...values,0),min=Math.min(...values,0)
  const rawStep=Math.max((max-min)/4,1)
  const base=10**Math.floor(Math.log10(rawStep))
  const step=base*([1,2,2.5,5,10].find(m=>m*base>=rawStep&&Number.isInteger(m*base))??10)
  const low=Math.floor(min/step)*step
  const high=max===0&&min===0?1:Math.ceil(max/step)*step
  const percent=(v:number)=>100*(v-low)/(high-low)
  const every=Math.max(1,Math.ceil(bins.length*62/Math.max(110,width-70)))
  const reading=(b:typeof bins[number])=>b.a.date+" · "+amount(b.a.value,k)+"   /   "+b.b.date+" · "+amount(b.b.value,k)
  const active=selected===null?null:bins[selected]
  const peak=current.reduce<Point|undefined>((best,p)=>p[k]!==null&&(!best||p[k]>best[k]!)?p:best,undefined)
  const missing=current.some(p=>p[k]===null)
  const caption=missing?"ზოგიერთი დღის მონაცემი ჯერ მიუწვდომელია.":current.length===1?reading(bins[0]!):
    k==="posts"?(current.some(p=>p.posts!>0)?"პოსტი გამოქვეყნდა "+current.filter(p=>p.posts!>0).length+" დღეს.":"ამ პერიოდში პოსტი არ გამოქვეყნებულა."):
    peak&&current.some(p=>p[k]!==0)?"ყველაზე მაღალი მაჩვენებელი · "+label(peak.date)+" · "+amount(peak[k],k):"ამ პერიოდში მაჩვენებელი ყოველდღე 0 იყო."
  return <section className="ov-report" ref={ref}>
    <div className="ov-line">
      <div><h2>{titles[k]}{current.length===1?"":stride===1?" დღეების მიხედვით":" · "+stride+"-დღიანი მონაკვეთები"}</h2>
        <p>{notes[k]}</p></div>
      {!empty&&<div className="ov-legend"><span>არჩეული პერიოდი</span><span>წინა პერიოდი</span></div>}
    </div>
    {empty?<div className="ov-empty" role="status"><Icon name="results"/><div>{empty}</div>{retry}</div>:
    <>
      <div className="ov-plot" role="group" aria-label={titles[k]} onPointerLeave={()=>setSelected(null)}>
        {Array.from({length:1+(high-low)/step},(_,j)=>low+j*step).map(n=>
          <div key={n} className={n===0?"ov-grid zero":"ov-grid"} style={{bottom:percent(n)+"%"}} aria-hidden="true"><span>{number(n)}</span></div>)}
        {bins.map((bin,i)=><button type="button" key={i} aria-label={reading(bin)} aria-pressed={selected===i}
          onClick={()=>setSelected(i)} onFocus={()=>setSelected(i)} onBlur={()=>setSelected(null)} onPointerEnter={()=>setSelected(i)}
          onKeyDown={e=>{if(e.key==="Escape")setSelected(null)}} className="ov-bin">
          {[bin.b,bin.a].map(({value:v},j)=><span key={j} className={"ov-column"+(j===0?" old":"")}>
            {v===null?<i style={{bottom:percent(0)+"%"}}>–</i>:<b style={{bottom:percent(Math.min(0,v))+"%",height:100*Math.abs(v)/(high-low)+"%"}}/>}
          </span>)}
          {i%every===0&&(i===0||bins.length-i>=every)&&<span className="ov-tick">{bin.a.first}</span>}
        </button>)}
      </div>
      <div className="ov-insight"><Icon name="results"/><span aria-live="polite">{active?reading(active):caption}</span></div>
    </>}
  </section>
}

type OverviewProps={gaHost?:string;brandId:string;brandName:string;accounts:Channel[];last:string;initial:Period;children?:ReactNode;details:boolean}
export function Overview({gaHost,brandId,brandName,accounts,last,initial,details,children}:OverviewProps){
  const [range,setRange]=useState(initial)
  const {from,to}=range
  const [k,setKey]=useState<Metric>("views")
  const [calendar,setCalendar]=useState(false)
  const [error,setError]=useState("")
  const [attempt,setAttempt]=useState(0)
  const [loaded,setLoaded]=useState<{id:string;report:Report}>()
  const size=days(from,to)
  const preset=to===last&&[1,7,30].includes(size)?size:null
  const params=new URLSearchParams({brand:brandId,from:to===last&&size<=30?shift(last,-6):from,to})
  const request=accounts.length?"/cabinet/metrics?"+params.toString():""
  const id=request+"#"+attempt
  useEffect(()=>{
    if(!request)return
    const controller=new AbortController()
    async function load(){
      try{
        const response=await fetch(request,{method:"POST",signal:controller.signal,cache:"no-store"})
        if(!response.ok)throw Error()
        const report:Report=await response.json()
        if(!controller.signal.aborted)setLoaded({id,report})
      }catch{
        if(!controller.signal.aborted)setLoaded({id,report:{status:"unavailable"}})
      }
    }
    void load()
    return ()=>controller.abort()
  },[id,request])
  const report=loaded?.id===id?loaded.report:undefined
  const series=report?.status==="ready"?report.series:[]
  const totals=windowData(series,from,to)
  const followers=sum(series.map(s=>s.currentFollowers??null))
  const have=totals.current.some(p=>p[k]!==null)
  const available=totals.current.some(p=>keys.some(field=>p[field]!==null))
  const issue=!brandId?<><strong>დაამატე შენი ბრენდი</strong><Link href="/cabinet?tab=brand">ბრენდის დამატება →</Link></>:
    !accounts.length?<><strong>დააკავშირე Facebook, Instagram ან LinkedIn</strong><Link href="/cabinet?tab=connections">ანგარიშის დაკავშირება →</Link></>:
    !report?"სტატისტიკა იტვირთება…":
    report.status==="access"?<>სტატისტიკაზე წვდომა შეზღუდულია. <Link href="/cabinet?tab=connections">შეამოწმე ნებართვები →</Link></>:
    report.status==="limit"?"სტატისტიკის განახლება დროებით შეჩერდა. სცადე ცოტა ხანში.":
    report.status==="unavailable"?"სტატისტიკის მიღება ვერ მოხერხდა. სცადე მოგვიანებით.":
    report.status==="pending"?"სტატისტიკის მიღება ჯერ არ ჩართულა.":
    !available?"ამ პერიოდის მონაცემები ჯერ არ მიგვიღია.":
    !have?"ამ პერიოდისთვის ეს მაჩვენებელი ჯერ არ გვაქვს.":null
  const change=(from:string,to:string)=>{
    if(!validPeriod(from,to,last)){
      setError(from>to?"დასაწყისი დასასრულს არ უნდა მოსდევდეს.":"აირჩიე მაქსიმუმ 90 დღე ბოლო ერთი წლიდან.")
      return
    }
    setRange({from,to});setCalendar(false);setError("")
  }
  return <div className="ov">
    <div className="ov-line ov-heading">
      <div><h1>{details?"შედეგები":"მიმოხილვა"}</h1><p>{[brandName||"UNDA Social",...new Set(accounts.map(a=>networks[a]))].join(" · ")}</p></div>
      <div className="ov-dates" role="group" aria-label="საანგარიშო პერიოდი">
        <div>{[1,7,30].map(n=><button key={n} type="button" aria-pressed={preset===n} onClick={()=>change(shift(last,1-n),last)}>{n} დღე</button>)}</div>
        <button className="ov-calendar" type="button" aria-label="კალენდარი" aria-expanded={calendar}
          aria-pressed={!preset} onClick={()=>{setCalendar(!calendar);setError("")}}><Icon name="week"/><span>კალენდარი</span></button>
      </div>
    </div>
    {calendar&&<form className="ov-custom" onSubmit={e=>{
      e.preventDefault()
      const fields=new FormData(e.currentTarget)
      change(String(fields.get("start")),String(fields.get("end")))
    }}>
      <label>დასაწყისი<input type="date" name="start" required min={shift(last,-365)} max={last} defaultValue={from}/></label>
      <label>დასასრული<input type="date" name="end" required min={shift(last,-365)} max={last} defaultValue={to}/></label>
      <button type="submit" className="cab-button">ჩვენება</button>
      {error&&<span role="alert">{error}</span>}
    </form>}
    {children}
    <div>
      <div className="ov-line ov-period" aria-live="polite"><strong>{period(from,to)}</strong>
        <span>შედარება · {period(shift(from,-size),shift(from,-1))}</span></div>
      <div className="ov-stats" role="group" aria-label="გრაფიკზე საჩვენებელი მაჩვენებელი">
        {keys.map(m=><button type="button" key={m} aria-pressed={m===k} onClick={()=>setKey(m)}>
          <span>{labels[m]}</span>
          {m==="followers"&&followers!==null?<><strong>{totals.total[m]===null?number(followers):amount(totals.total[m],m)}</strong>
            <span className="ov-move">{totals.total[m]===null?<span>მიმდინარე რაოდენობა</span>:<>
              <b>ახლა · {number(followers)}</b><span>წინა · {amount(totals.before[m],m)}</span></>}</span></>:
            <><strong>{amount(totals.total[m],m)}</strong>
              <Delta now={totals.total[m]} before={totals.before[m]} k={m}/></>}
        </button>)}
      </div>
    </div>
    <Chart key={k+from+to} k={k} current={totals.current} previous={totals.previous} empty={issue}
      retry={report?.status==="unavailable"&&<button type="button" className="cab-tool" onClick={()=>setAttempt(attempt+1)}>სცადე თავიდან</button>}/>
    {gaHost&&<GAReport host={gaHost} brandId={brandId} from={from} to={to}/>}
    {details&&series.length>0&&<section className="ov-breakdown"><h2>ქსელების მიხედვით</h2>
      {series.map((s,i)=>{
        const data=windowData([s],from,to)
        return <details key={i}><summary>{networks[s.channel]} · {titles[k]} · {amount(data.total[k],k)}</summary>
          <table><thead><tr><th>თარიღი</th><th>არჩეული</th><th>წინა</th></tr></thead>
            <tbody>{data.current.map((row,j)=><tr key={row.date}><th>{label(row.date)}</th><td>{amount(row[k],k)}</td><td>{amount(data.previous[j]![k],k)}</td></tr>)}</tbody></table>
        </details>
      })}
    </section>}
    <div className="ov-line ov-bottom"><span>სრული დღეები · UTC{keys.some(m=>totals.total[m]===null)?" · „—“ მონაცემი ჯერ არ გვაქვს":""}</span>
      {brandId&&<Link href={"/cabinet?tab="+(details?"overview":"results")+"&from="+from+"&to="+to}>
        {details?"მიმოხილვა":"დეტალური შედეგები"} →</Link>}</div>
  </div>
}
