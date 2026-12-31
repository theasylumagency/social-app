"use client"

import { useRef, useState } from "react"
import {
  checkDocument, consentVersion, draftAmendment, imageLimit, textLimit, type MaterialPreview
} from "../../lib/brand/material-review"

async function prepare(file:File){
  if(/\.(md|txt)$/i.test(file.name)){
    if(file.size>textLimit)throw Error()
    return new Blob([checkDocument(new Uint8Array(await file.arrayBuffer()))],{type:"text/plain"})
  }
  if(!/\.(png|jpe?g)$/i.test(file.name)||file.size>6*1024*1024)throw Error()
  const signature=new Uint8Array(await file.slice(0,8).arrayBuffer())
  const expected=/\.png$/i.test(file.name)?[137,80,78,71,13,10,26,10]:[255,216,255]
  if(expected.some((value,i)=>signature[i]!==value))throw Error()
  // Send only a resized preview without EXIF, file name or geolocation.
  const bitmap=await createImageBitmap(file)
  try{
    if(bitmap.width*bitmap.height>24000000)throw Error()
    const canvas=document.createElement("canvas")
    const ctx=canvas.getContext("2d")
    if(!ctx)throw Error()
    for(const size of [1280,960,720]){
      const ratio=Math.min(1,size/Math.max(bitmap.width,bitmap.height))
      canvas.width=Math.max(1,Math.round(bitmap.width*ratio))
      canvas.height=Math.max(1,Math.round(bitmap.height*ratio))
      ctx.fillStyle="white"
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
      const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/jpeg",0.85))
      if(blob?.type==="image/jpeg"&&blob.size<=imageLimit)return blob
    }
    throw Error()
  }finally{bitmap.close()}
}

type Props={brand:string;draft:string;edit:(s:string)=>void;disabled:boolean}
export function MaterialReview({brand,draft,edit,disabled}:Props){
  const picker=useRef<HTMLInputElement>(null)
  const [file,select]=useState<File|null>(null)
  const [rights,setRights]=useState(false)
  const [consent,approve]=useState(false)
  const [busy,setBusy]=useState(false)
  const [message,say]=useState("")
  const [preview,show]=useState<MaterialPreview|null>(null)
  const [index,choose]=useState(0)
  const [statement,write]=useState("")
  const [undo,remember]=useState<{from:string;to:string}|null>(null)
  const finding=preview?.findings[index]
  const proposed=file&&finding&&preview?draftAmendment(draft,file.name,preview.id,finding,statement):null
  const locked=disabled||busy

  function clear(next:File|null){
    if(!next&&picker.current)picker.current.value=""
    select(next);setRights(false);approve(false);show(null);choose(0);write("");say("")
  }
  async function analyze(){
    if(!file||locked||!rights||!consent)return
    approve(false);setRights(false);setBusy(true);say("")
    try{
      const body=await prepare(file).catch(()=>null)
      if(!body){say("ფაილი ვერ წავიკითხეთ. შეამოწმე ფორმატი და ზომა.");return}
      const response=await fetch("/cabinet/brand?materials=review&brand="+encodeURIComponent(brand),{
        method:"POST",cache:"no-store",body,
        headers:{"X-Unda-Consent":consentVersion,"X-Unda-Rights":"yes"}
      })
      if(!response.ok){
        say(response.status===429?"მცდელობების ლიმიტი ამოიწურა. მოგვიანებით სცადე.":
          response.status===403?"გადაამოწმე წვდომა და გამოწერა.":
          "ანალიზი ვერ დასრულდა. ჩანაწერი უცვლელია.")
        return
      }
      show(await response.json() as MaterialPreview)
    }catch{say("კავშირი შეწყდა. ჩანაწერი უცვლელია.")}
    finally{setBusy(false)}
  }

  return <details>
    <summary>დოკუმენტის ან ფოტოს განხილვა</summary>
    <p className="cab-help">აირჩიე ერთი ფაილი. TXT ან MD უნდა იყოს UTF-8 ფორმატში, 24 კბ-მდე და არაუმეტეს 9 000 სიმბოლოსი. JPG ან PNG მიიღება 6 მბ-მდე და 24 მეგაპიქსელამდე. ფოტო შემცირდება და გამჭვირვალე ფონი გათეთრდება.</p>
    <p>UNDA ფაილს და პასუხს არ ინახავს. მხოლოდ შენ მიერ შენახული დაზუსტება და მისი წყარო დარჩება ჩანაწერის ისტორიაში. ნუ გაგზავნი პირად მონაცემებს ან საიდუმლო ინფორმაციას.</p>
    <input type="file" aria-label="ბრენდის დოკუმენტი ან ფოტო" ref={picker} disabled={locked||!!preview}
      accept=".md,.txt,.jpg,.jpeg,.png" onChange={e=>clear(e.target.files?.[0]??null)}/>
    {file&&!preview&&<>
      <label className="ov-check"><input type="checkbox" checked={rights} disabled={locked}
        onChange={e=>{setRights(e.target.checked);approve(false)}}/>უფლება მაქვს მასალა ანალიზისთვის გავაზიარო.</label>
      <label className="ov-check"><input type="checkbox" checked={consent} disabled={locked||!rights}
        onChange={e=>approve(e.target.checked)}/>თანახმა ვარ, UNDA-მ ამ ერთი ანალიზისთვის დოკუმენტის ტექსტი ან ფოტოს შემცირებული ასლი OpenAI-ს გადასცეს.</label>
      <button type="button" className="cab-tool" disabled={locked||!consent||!rights} onClick={()=>void analyze()}>მასალის განხილვა</button>
    </>}
    {busy&&<p role="status">მასალა მუშავდება…</p>}
    {preview&&<>
      <p>წინასწარი შეფასება · {file?.name} · {preview.id}</p>
      {preview.findings.length===0?<p>ამ მასალიდან დასაბუთებული მიგნება ვერ გამოვყავით.</p>:<>
        <p>შეადარე წყაროს. ვიზუალური დაკვირვება შეიძლება მცდარი იყოს. ვარაუდი და კითხვა ჩანაწერში არ გადაიტანება.</p>
        {preview.findings.map((f,i)=><section key={i} style={{overflowWrap:"anywhere"}}>
          <p><strong>{i+1}. {f.source}</strong></p>
          <p>დაკვირვება · {f.observation}</p>
          {f.hypothesis.trim() && <p>ვარაუდი · {f.hypothesis}</p>}
          {f.question.trim() && <p>დასაზუსტებელი · {f.question}</p>}
        </section>)}
        <label>რომელ წყაროს ეხება შენი დაზუსტება?
          <select disabled={locked} value={index} onChange={e=>{choose(Number(e.target.value));write("")}}>
            {preview.findings.map((_,i)=><option value={i} key={i}>მიგნება {i+1}</option>)}
          </select>
        </label>
        <label>საკუთარი სიტყვებით დაწერე, რას ადასტურებ ან ასწორებ
          <textarea value={statement} rows={3} maxLength={1200} disabled={locked} onChange={e=>write(e.target.value)}/>
        </label>
        <p className="cab-help">მონახაზში შევა შენი ტექსტი, ფაილის სახელი, ასლის კოდი და ციტატა ან ფოტოს მონაკვეთის აღწერა. შენახვამდე შეგიძლია შეცვალო ან წაშალო.</p>
        {statement.trim()&&!proposed&&<p>მონახაზი ზედმეტად გრძელია. შეამცირე ტექსტი.</p>}
        <button type="button" className="cab-tool" disabled={locked||!proposed}
          onClick={()=>{if(proposed){remember({from:draft,to:proposed});edit(proposed);write("");say("დაემატა მონახაზს. შენახვამდე შეამოწმე ქვემოთ.")}}}>მონახაზში დამატება</button>
      </>}
    </>}
    {file&&<button type="button" disabled={locked} onClick={()=>clear(null)}>ფაილის და შეფასების დახურვა</button>}
    {undo&&draft===undo.to&&<button type="button" disabled={locked} onClick={()=>{edit(undo.from);remember(null);say("")}}>ბოლო დამატების გაუქმება</button>}
    {message&&<p role="status">{message}</p>}
  </details>
}
