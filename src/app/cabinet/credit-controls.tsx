"use client"
import { useState } from "react"

export type Options = { enabled:boolean; threshold:number; quantity:number; limit:number; spent:number; pending:number }
const endpoint="/sandbox/manage?section=credits"
const gel=(amount:number)=>(amount/100).toFixed(2)+" ₾"
const integer=(s:string,minimum:number,max:number)=>/^\d{1,6}$/.test(s)&&+s>=minimum&&+s<=max
export function BuyCredits({requestId,unit,max,canSave,local=false,liveActor=""}:{liveActor?:string;local?:boolean;requestId:string;unit:number;max:number;canSave:boolean}){
  const [quantity,set]=useState("20")
  const valid=integer(quantity,1,max)
  return <form method="post" action={endpoint} className="vc-stack">
    {liveActor&&<><input type="hidden" name="mode" value="live"/><input type="hidden" name="actor" value={liveActor}/></>}
    <input type="hidden" name="action" value="buy"/><input type="hidden" name="requestId" value={requestId}/>
    <input type="hidden" name="amount" value={valid?unit*Number(quantity):0}/>
    <div className="vc-cols">
      <label>კრედიტების რაოდენობა<input name="quantity" type="number" min="1" max={max} step="1" required inputMode="numeric" value={quantity} onChange={e=>set(e.target.value)}/></label>
      <div aria-live="polite"><span className="cab-tag">{liveActor?"გადასახდელი":"ჯამი · სატესტო"}</span><h3>{valid?gel(unit*Number(quantity)):"მიუთითე დადებითი მთელი რიცხვი"}</h3></div>
    </div>
    {!liveActor&&canSave&&<label className="vc-check"><input type="checkbox" name="save" value="yes"/>შევინახოთ სატესტო ბარათი კრედიტების ავტომატური შევსებისთვის. ფუნქციას ცალკე ჩართავ.</label>}
    {liveActor?<p className="cab-help">გადახდა ერთჯერადია. ბარათს არ ვინახავთ. შეძენილი კრედიტები მომდევნო თვეში გადადის. მათზე 30-დღიანი გარანტია არ ვრცელდება.</p>:
    !local&&<p className="cab-help">გამოიყენე მხოლოდ სატესტო ბარათი. რეალური თანხა არ ჩამოგეჭრება. ცალკე შეძენილ კრედიტებზე 30-დღიანი გარანტია არ ვრცელდება.</p>}
    <div><button className="cab-button" disabled={!valid}>{liveActor?"გადახდა →":local?"სატესტო კრედიტების დამატება":"სატესტო გადახდაზე გადასვლა →"}</button></div>
  </form>
}

export function RefillSettings({settings:s,unit,max,remaining,hasCard,canSave}:{settings:Options;unit:number;max:number;remaining:number;hasCard:boolean;canSave:boolean}){
  const [threshold,setT]=useState(String(s.threshold))
  const [quantity,setQ]=useState(String(s.quantity))
  const [limit,setL]=useState((s.limit/100).toFixed(2))
  const [enable,setE]=useState(s.enabled)
  const amount=Number(quantity)*unit
  const budget=Math.round(Number(limit.replace(",","."))*100)
  const fields=integer(threshold,0,max)&&integer(quantity,1,max)&&/^\d{1,7}([.,]\d{1,2})?$/.test(limit)&&budget>0&&budget<=100000000
  const valid=fields&&budget>=amount
  const left=budget-s.spent-s.pending
  return <form method="post" action={endpoint} className="vc-stack">
    <input type="hidden" name="action" value="settings"/><input type="hidden" name="unit" value={unit}/>
    <div className="vc-cols">
      <label>ბალანსის ზღვარი<input type="number" name="threshold" min="0" max={max} step="1" inputMode="numeric" value={threshold} onChange={e=>setT(e.target.value)} required/></label>
      <label>დასამატებელი კრედიტები<input type="number" name="quantity" min="1" max={max} step="1" inputMode="numeric" value={quantity} onChange={e=>setQ(e.target.value)} required/></label>
      <label>თვის ლიმიტი, ₾<input name="limit" type="text" inputMode="decimal" value={limit} onChange={e=>setL(e.target.value)} required/></label>
    </div>
    <div aria-live="polite" className="vc-quote">
      {valid?<>
        <p>როცა ბალანსი {Number(threshold)}-მდე შემცირდება, {gel(amount)}-ად დაემატება {Number(quantity)} კრედიტი.</p>
        <small>ამ პერიოდში კიდევ {Math.max(0,Math.floor(left/amount))} შევსებაა შესაძლებელი. ლიმიტი მხოლოდ ავტომატურ შევსებას ეხება.</small>
        {remaining<=Number(threshold)&&<p>ბალანსი უკვე ზღვარზეა ან მის ქვემოთ. შევსება ამოქმედდება, როცა ნაშთი ზღვარს გადააჭარბებს და ისევ შემცირდება.</p>}
      </>:<p role="alert">{fields?"ლიმიტი სულ მცირე "+gel(amount)+" უნდა იყოს.":"ზღვარი შეიძლება იყოს 0. რაოდენობა შეიყვანე მთელი რიცხვით, ლიმიტი კი ლარებში."}</p>}
    </div>
    {canSave&&hasCard?<label className="vc-check"><input type="checkbox" name="enabled" value="yes" checked={enable} onChange={e=>setE(e.target.checked)}/>ვრთავ ავტომატურ შევსებას მითითებული პირობებით. გადახდა სატესტოა.</label>:
      <p className="cab-help">{canSave?<>ჩასართავად <a href="#purchase">შეძენისას</a> შეინახე სატესტო ბარათი.</>:"სატესტო მერჩანტზე განმეორებითი გადახდა ჯერ არ დადასტურებულა. შეგიძლია შეინახო პარამეტრები."}</p>}
    <div><button disabled={!valid} className="cab-button">{enable&&canSave&&hasCard?"შენახვა და ჩართვა":"პარამეტრების შენახვა"}</button></div>
  </form>
}
