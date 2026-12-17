"use client"

import {useState} from "react"
import type {TagMatch} from "../../lib/brand/ga-matches"

const messages={
  exact:"საიტის მთავარ გვერდზე ნაპოვნი ტეგი დაკავშირებულ ვებნაკადს ემთხვევა.",
  multiple:"მთავარ გვერდზე რამდენიმე ტეგია. მათ შორის არის დაკავშირებული ვებნაკადის ტეგიც.",
  different:"მთავარ გვერდზე სხვა ტეგი ვიპოვეთ. კავშირის შეცვლამდე გადაამოწმე, რომელ ვებნაკადში აღირიცხება ვიზიტები.",
  unknown:"მთავარი გვერდიდან ტეგის დადასტურება ვერ შევძელით. შესაძლოა ის ვიზიტორის თანხმობის შემდეგ იტვირთება. კავშირი უცვლელია.",
  access:"გადაამოწმე Google-ის ნებართვა და ვებნაკადის მისამართი. საჭიროების შემთხვევაში გახსენი „კავშირის მართვა“.",
  retry:"შემოწმება ვერ დასრულდა. სცადე ცოტა მოგვიანებით."
}
type Check={status:TagMatch|"access"|"retry";id?:string}
export function GATagCheck({brand,link}:{brand:string;link:string}){
  const [state,setState]=useState<Check|null>(null)
  const [busy,setBusy]=useState(false)
  async function check(){
    setBusy(true)
    setState(null)
    try{
      const response=await fetch("/cabinet/brand",{
        method:"POST",cache:"no-store",signal:AbortSignal.timeout(21000),
        body:new URLSearchParams({action:"ga.verify",id:brand,link})
      })
      if(response.status===401||response.status===403){setState({status:"access"});return}
      if(!response.ok)throw Error()
      const {tagMatch,measurementId}=await response.json()
      if(!["exact","multiple","different","unknown"].includes(tagMatch))throw Error()
      const id=typeof measurementId==="string"&&/^G-[A-Z0-9]{10}$/.test(measurementId)?measurementId:""
      setState({status:tagMatch,id})
    }catch{setState({status:"retry"})}
    finally{setBusy(false)}
  }
  return <div className="ga-check">
    <button type="button" className="cab-tool" disabled={busy} onClick={check}>{busy?"ვამოწმებთ…":state?"ტეგის ხელახლა შემოწმება":"ტეგის შემოწმება"}</button>
    <div role="status" aria-live="polite" aria-busy={busy}>
      {state&&<p data-match={state.status}>{messages[state.status]}
        {state.id&&<small>დაკავშირებული ნაკადის კოდი · <bdi dir="ltr">{state.id}</bdi></small>}
      </p>}
    </div>
  </div>
}
