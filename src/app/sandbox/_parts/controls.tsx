"use client"

import { useEffect, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"

export function CheckStatus() {
  const router=useRouter()
  useEffect(()=>{
    let count=0
    const id=setInterval(()=>{router.refresh();if(++count===6) clearInterval(id)},5000)
    return ()=>clearInterval(id)
  },[router])
  return <button type="button" className="auth-primary" onClick={()=>router.refresh()}>სტატუსის შემოწმება</button>
}
export function CopyTestCard(){
  const [label,setLabel]=useState("კოპირება")
  return <button type="button" className="auth-text-button" onClick={async ()=>{
    try {await navigator.clipboard.writeText("4444555511116666");setLabel("დაკოპირდა")}
    catch {setLabel("მონიშნეთ ნომერი")}
  }}>{label}</button>
}

export function BrandDraft({website,notes}:{website:string;notes:string}){
  const [text,setText]=useState(notes)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState("")
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    setBusy(true)
    try{
      const response=await fetch("/sandbox/save",{method:"POST",body:data})
      setMessage(response.ok?"მონახაზი შენს ანგარიშში შეინახა.":response.status===401?"სესია დასრულდა. შენახვამდე ხელახლა შედი ანგარიშში.":"შეამოწმე მისამართი ან მიუთითე აღწერა.")
    }catch {setMessage("შენახვა ვერ მოხერხდა. ხელახლა სცადე.")}
    finally {setBusy(false)}
  }
  return <form className="auth-form" onSubmit={save} onChange={()=>setMessage("")}>
    <label>ბრენდის ვებსაიტი<input autoComplete="off" name="website" type="url" disabled={busy} maxLength={250} defaultValue={website} placeholder="https://example.com"/></label>
    <label>მოკლე აღწერა<textarea name="notes" rows={5} maxLength={1400} value={text} disabled={busy} onChange={e=>setText(e.target.value)} placeholder="რას აკეთებს შენი ბრენდი და ვისთვის?"/></label>
    {!text && <button type="button" className="auth-text-button" onClick={()=>{setText("„თიხა“ კერამიკის პატარა სახელოსნოა. ხელით ვამზადებთ ყოველდღიური მოხმარების ჭურჭელს. გვინდა ადამიანებს ვაჩვენოთ, როგორ იქმნება თითოეული ნივთი.");setMessage("")}}>„თიხის“ მაგალითის ჩასმა</button>}
    <button className="auth-primary" disabled={busy}>{busy?"ინახება…":"მონახაზის შენახვა"}</button>
    {message && <p role="status">{message}</p>}
  </form>
}
