"use client"

import { useEffect, useState } from "react"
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

