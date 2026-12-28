"use client"

import { MaterialReview } from "./material-review"
import { useState } from "react"
import type { MaterialView } from "../../lib/brand/materials"

export function BrandMaterials({brand}:{brand:string}){
  const [view,setView]=useState<MaterialView|null>(null)
  const [text,setText]=useState("")
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState("")
  const [stale,setStale]=useState(false)
  const url=(mode:string)=>"/cabinet/brand?materials="+mode+"&brand="+encodeURIComponent(brand)
  async function load(edit=false,keepDraft=false){
    setBusy(true)
    setMessage("")
    try{
      const response=await fetch(url(edit?"edit":"view"),edit?{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({body:text,version:view?.version})
      }:{cache:"no-store"})
      if(response.status===409){
        setStale(true)
        setMessage("ჩანაწერი სხვა ფანჯარაში შეიცვალა. შენი ტექსტი შენარჩუნებულია. შენახვამდე შეადარე ახალი ვერსია.")
        return
      }
      if(!response.ok)throw Error()
      const fresh=await response.json() as MaterialView
      setView(fresh)
      if(!keepDraft)setText(fresh.body)
      setStale(false)
      if(edit)setMessage("დაზუსტება შენახულია.")
      if(keepDraft)setMessage("შენი მონახაზი ქვემოთ დარჩა. შენახვამდე გაითვალისწინე განახლებული ჩანაწერი.")
    } catch{setMessage("ჩანაწერი ვერ განვაახლეთ. კიდევ სცადე.")}
    finally{setBusy(false)}
  }
  return <details className="portrait-fold" onToggle={e=>{
    if(e.currentTarget.open&&!view&&!busy)void load()
  }}>
    <summary>ბრენდის სამუშაო ჩანაწერი და წყაროები</summary>
    <section className="cab-panel">
      {busy&&!view&&<p role="status">ჩანაწერი იტვირთება…</p>}
      {view&&<>
        <p>აქ ჩანს, რას დაეყრდნო გუნდი და რა დარჩა გასარკვევი. შეგიძლია ფაქტი შეასწორო ან ახალი წყარო მიუთითო.</p>
        <div className="cab-actions">
          <a href={url("download")} download="Brand-Materials.md">Brand-Materials.md</a>
          {view.growth&&<a href={url("growth")} download="Growth-Recommendation.md">ზრდის სტრატეგის რეკომენდაცია ↓</a>}
        </div>
        <details open={stale||undefined}>
          <summary>ჩანაწერის ნახვა</summary>
          <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"54vh",overflowY:"auto"}}>{view.markdown}</p>
        </details>
        {view.growth&&<details><summary>აუდიტორია და ზრდის რეკომენდაცია</summary>
          <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{view.growth}</p></details>}
        <MaterialReview key={view.version} brand={brand} draft={text} edit={setText} disabled={busy||stale}/>
        <label>მფლობელის დაზუსტება
          <textarea rows={5} maxLength={16000} value={text} disabled={busy} onChange={e=>setText(e.target.value)}
            placeholder="რომელ ჩანაწერს ეხება ცვლილება, რა გავითვალისწინოთ და სად შეიძლება ამის გადამოწმება?"/>
        </label>
        <p className="cab-help">შესწორება ცალკე ინახება და ახალი კვლევისას წყაროდ გამოიყენება. მიმდინარე გეგმას ავტომატურად არ ცვლის.</p>
        <div className="cab-actions">
          <button type="button" className="cab-button" onClick={()=>void load(true)} disabled={busy||stale||text.trim()===view.body}>დაზუსტების შენახვა</button>
          <button type="button" disabled={busy} onClick={()=>void load(false,text!==view.body)}>ბოლო ვერსიის ნახვა</button>
        </div>
        {view.previous.length>0&&<details><summary>წინა შესწორებები</summary>
          {view.previous.map(r=><p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}} key={r.revision}>
            {new Date(r.at).toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})} · {r.body||"ძველი დაზუსტება მოიხსნა."}</p>)}
        </details>}
      </>}
      {message&&<p role="status">{message}</p>}
      {!view&&!busy&&message&&<button type="button" onClick={()=>void load()}>ხელახლა ცდა</button>}
    </section>
  </details>
}
