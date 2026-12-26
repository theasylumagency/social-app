"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import type { ConnectionAccountView } from "../../application/social-connections/view"
import type { PageChoice } from "../../application/social-connections/connection-flow"
import { connectionNotice } from "../../application/social-connections/connection-notice"
import { Icon } from "./icons"

type Channel = ConnectionAccountView["channel"]
const networks = ["facebook", "instagram", "linkedin"] as const
const networkTitle = { facebook: "Facebook გვერდი", instagram: "Instagram ანგარიში", linkedin: "LinkedIn პროფილი ან გვერდი" }
type Props = {
  directInstagram?: {username:string;connected:boolean;href:string}|null
  brandId: string
  brandName?: string
  home?: string
  accounts: ConnectionAccountView[]
  available: boolean
  canStart?: boolean
  intentId: string
  outcome: string
}

function NetworkIcon({ channel }: { channel: Channel }) {
  return <span className={"social-icon social-" + channel}><Icon name={channel}/></span>
}

function StartCard({ channel, busy, disabled, onStart }: {
  channel: Channel; busy: boolean; disabled: boolean; onStart: () => void
}) {
  const facebook = channel === "facebook"
  return <section className="social-card social-start">
    <header><NetworkIcon channel={channel}/><h2>{networkTitle[channel]}</h2></header>
    {channel === "linkedin" ? <ol>
      <li>შედი LinkedIn-ში შენი პირადი პროფილით. კომპანიის გვერდის დასაკავშირებლად მისი მართვის უფლება უნდა გქონდეს.</li>
      <li>გაეცანი მოთხოვნილ ნებართვებს და დაადასტურე წვდომა.</li>
      <li>თუ რამდენიმე არჩევანი გაქვს, UNDA-ში მონიშნე კომპანიის გვერდი ან პირადი პროფილი, სადაც პოსტები უნდა გამოქვეყნდეს.</li>
    </ol> : facebook ? <ol>
      <li>გადახვალ Facebook-ის ავტორიზაციის გვერდზე. შედი იმ პროფილით, რომლითაც გვერდს მართავ.</li>
      <li>მონიშნე ბრენდის გვერდი. თუ გვერდი Meta-ს ბიზნესპორტფელშია, აირჩიე შესაბამისი ბიზნესიც. გაეცანი ნებართვებს და დაადასტურე წვდომა.</li>
      <li>UNDA-ში დაბრუნებისას დაადასტურე, რომელი გვერდი დავაკავშიროთ.</li>
    </ol> : <ol>
      <li>გადახვალ Instagram-ის ავტორიზაციის გვერდზე. შედი ბრენდის პროფესიული ანგარიშით.</li>
      <li>გადაამოწმე ანგარიშის სახელი, გაეცანი მოთხოვნილ ნებართვებს და დაადასტურე წვდომა.</li>
      <li>UNDA-ში დაბრუნებისას ნახავ კავშირის სტატუსს.</li>
    </ol>}
    <button className="social-primary" type="button" onClick={onStart} disabled={disabled} aria-busy={busy}>
      {busy ? "გადაგიყვანთ…" : facebook ? "Facebook-ზე გადასვლა" : channel === "linkedin" ? "LinkedIn-ზე გადასვლა" : "Instagram-ზე გადასვლა"}
      {!busy&&<span aria-hidden="true">↗</span>}
    </button>
  </section>
}

function ActiveCard({ account, brandName, disabled, busy, onDisconnect }: {
  account: ConnectionAccountView; brandName?: string | undefined; disabled: boolean; busy: boolean; onDisconnect: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = "disconnect-" + account.id
  return <section className="social-card social-active">
    <header>
      <NetworkIcon channel={account.channel}/>
      <div className="social-identity">
        <span>{account.linkedInKind==="organization"?"LinkedIn კომპანიის გვერდი":
          account.linkedInKind==="member"?"LinkedIn პირადი პროფილი":networkTitle[account.channel]}</span>
        <h2>{account.name}</h2>
      </div>
      <span className="social-success"><Icon name="check"/>დაკავშირებულია</span>
    </header>
    <p>{brandName ? <>ბრენდი „{brandName}“</> : "შენი ბრენდი"} ამ {account.channel==="facebook"?"გვერდს":"ანგარიშს"} უკვე დაუკავშირდა. დამატებითი დადასტურება აღარ გჭირდება.</p>
    <details className="social-manage">
      <summary>კავშირის მართვა</summary>
      <div className="social-settings">
        <div><h3>მინიჭებული ნებართვები</h3>
          <p>პოსტების გამოქვეყნება · {account.canPublish?"ნებადართულია":"წვდომა არ არის"}</p>
          <p>სტატისტიკის ნახვა · {account.canFetchAnalytics?"ნებადართულია":"წვდომა არ არის"}</p>
        </div>
        <button type="button" className="social-danger" disabled={disabled} onClick={()=>dialog.current?.showModal()}>
          {busy?"ითიშება…":"კავშირის გათიშვა"}
        </button>
      </div>
    </details>
    <dialog ref={dialog} className="social-dialog" aria-labelledby={title} aria-describedby={title+"-copy"}>
      <h3 id={title}>გავთიშოთ „{account.name}“?</h3>
      <p id={title+"-copy"}>UNDA დაკარგავს ამ ანგარიშზე წვდომას. შენახული ჩანაწერები და კავშირის ისტორია შენთან დარჩება.</p>
      <div className="social-actions">
        <button type="button" className="social-primary" onClick={()=>dialog.current?.close()}>კავშირის დატოვება</button>
        <button type="button" className="social-danger" disabled={disabled} onClick={()=>{dialog.current?.close();onDisconnect()}}>დიახ, გათიშე</button>
      </div>
    </dialog>
  </section>
}

export function ConnectionsClient({ directInstagram, brandId, brandName, accounts, available, canStart=true, intentId, outcome, home="/workspace/connections" }: Props) {
  const router = useRouter()
  const [starting, setStarting] = useState<Channel|null>(null)
  const [disconnecting, setDisconnecting] = useState<string|null>(null)
  const [message, setMessage] = useState(connectionNotice(outcome) ?? (outcome==="failed"?"კავშირი ვერ დადასტურდა. სცადე თავიდან და გადაამოწმე, რომელ ანგარიშს აძლევ წვდომას.":""))
  const active = accounts.filter(a=>a.connected)
  const ig=active.some(a=>a.channel==="instagram")?null:directInstagram
  const choices = networks.filter(c=>!(ig&&c==="instagram")&&!active.some(a=>a.channel===c))
  const disabled = !available || !!starting || !!disconnecting
  useEffect(()=>{
    // Coming back with the browser Back button may restore the pre-redirect UI.
    const resume = (event: PageTransitionEvent) => { if(event.persisted) {setStarting(null);router.refresh()} }
    window.addEventListener("pageshow",resume)
    return ()=>window.removeEventListener("pageshow",resume)
  },[router])

  async function start(channel:Channel) {
    if(disabled||!canStart)return
    setStarting(channel)
    setMessage("")
    try {
      const response=await fetch("/api/social/connections/"+channel,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({brandId})})
      const result=await response.json()
      if(response.ok && result.connected===true) {
        window.location.replace(home+(home.includes("?")?"&":"?")+"connection=connected")
        return
      }
      if(!response.ok || !result.authUrl) {
        setStarting(null)
        setMessage(connectionNotice(result?.code) ?? (response.status===429?"ბევრი მცდელობა იყო. სცადე ცოტა მოგვიანებით.":
          response.status===401?"სესია დასრულდა. ხელახლა შედი UNDA-ში.":
          response.status===403?"შეამოწმე, აქტიურია თუ არა შენი გამოწერა.":"ავტორიზაციის გვერდი ვერ გაიხსნა. სცადე თავიდან."))
        return
      }
      window.location.assign(result.authUrl)
    } catch { setStarting(null);setMessage("ავტორიზაციის გვერდი ვერ გაიხსნა. შეამოწმე ინტერნეტკავშირი და სცადე თავიდან.") }
  }

  async function disconnect(account:ConnectionAccountView) {
    if(disabled)return
    setDisconnecting(account.id)
    setMessage("")
    try {
      const response=await fetch("/api/social/connections/disconnect",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({brandId,accountId:account.id})})
      if(!response.ok)throw Error()
      // Drop a previous success URL and reload the current server state together.
      window.location.replace(home)
    } catch {
      setMessage("გათიშვა ვერ დადასტურდა. გადაამოწმე კავშირის სტატუსი და სცადე თავიდან.")
      setDisconnecting(null)
      router.refresh()
    }
  }

  if(intentId) return <div className="social-flow">
    <AccountPicker key={intentId} intentId={intentId} brandId={brandId} brandName={brandName} home={home}/>
  </div>
  return <div className="social-flow">
    {message&&<p role="alert" className="social-alert">{message}</p>}
    {active.map(a=><ActiveCard key={a.id} account={a} brandName={brandName} disabled={disabled} busy={disconnecting===a.id} onDisconnect={()=>void disconnect(a)}/>)}
    {ig&&<section className={"social-card "+(ig.connected?"social-active":"social-start")}>
      <header><NetworkIcon channel="instagram"/><div className="social-identity">
        <span>Instagram ანგარიში</span><h2>@{ig.username}</h2></div>
        {ig.connected&&<span className="social-success"><Icon name="check"/>დაკავშირებულია</span>}
      </header>
      <p>{ig.connected?<>ბრენდს „{brandName}“ ეს ანგარიში პირდაპირ უკავშირდება.</>:
        <>ბრენდისთვის „{brandName}“ დააკავშირე @{ig.username}. Meta-ში აირჩიე მხოლოდ ამ ბრენდის Facebook-გვერდი და Instagram-ანგარიში.</>}</p>
      <div className="social-actions"><a href={ig.href}>{ig.connected?"Instagram-ის კავშირის მართვა":"Instagram-ის დაკავშირება"} →</a></div>
    </section>}
    {!available&&<p className="social-alert" role="status">კავშირების მართვა დროებით მიუწვდომელია. სცადე მოგვიანებით.</p>}
    {canStart&&choices.length>0&&<>
      {!active.length&&!ig&&<p className="social-intro">აირჩიე, რომელი ქსელით დაიწყებ. სხვა ქსელების დამატება მოგვიანებითაც შეგიძლია.</p>}
      <div className="social-grid">
        {choices.map(channel=><StartCard key={channel} channel={channel} disabled={disabled} busy={starting===channel} onStart={()=>void start(channel)}/>)}
      </div>
    </>}
    <div className="social-foot"><Icon name="info"/><div>
      <p>დაკავშირებისას არაფერი გამოქვეყნდება. <Link href="/privacy">როგორ ვიყენებთ მონაცემებს</Link></p>
      {canStart&&choices.length>0&&<details className="social-provider">
        <summary>რატომ შეიძლება გამოჩნდეს სხვა სახელი ავტორიზაციისას?</summary>
        <p>UNDA სოციალური ანგარიშების დასაკავშირებლად იყენებს სერვისს სახელად Zernio. ამიტომ Facebook-მა, Instagram-მა ან LinkedIn-მა შეიძლება ნებართვა ამ სახელით მოგთხოვოს. სანამ წვდომას დაადასტურებ, გადაამოწმე არჩეული ანგარიში და ნებართვები.</p>
      </details>}
    </div></div>
  </div>
}

type PickerState = {kind:"loading"|"expired"|"error"|"session"|"mismatch"}
  | {kind:"notice"; message:string}
  | {kind:"missing"; channel:"facebook"|"linkedin"}
  | {kind:"ready"; channel:"facebook"|"linkedin"; pages:PageChoice[]}

function choiceLabel(page:PageChoice) {
  if (page.kind === "organization") return "კომპანიის გვერდი"
  if (page.kind === "member") return "პირადი პროფილი"
  return ""
}

function AccountPicker({ intentId, brandId, brandName, home }: {
  intentId:string;brandId:string;brandName:string|undefined;home:string
}) {
  const [state,setState]=useState<PickerState>({kind:"loading"})
  const [selected,setSelected]=useState("")
  const [busy,setBusy]=useState(false)
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){
      try {
        const res=await fetch("/api/social/connections/pages?intent="+encodeURIComponent(intentId),{signal:controller.signal,cache:"no-store"})
        const data=await res.json()
        if(controller.signal.aborted)return
        if(res.status===401)setState({kind:"session"})
        else if(data.code==="expired"||data.code==="invalidFlow")setState({kind:"expired"})
        else if(!res.ok||!Array.isArray(data.pages))setState({kind:"error"})
        else if(data.brandId!==brandId)setState({kind:"mismatch"})
        else if(data.channel!=="facebook" && data.channel!=="linkedin")setState({kind:"error"})
        else if(!data.pages.length)setState({kind:"missing",channel:data.channel})
        else setState({kind:"ready",channel:data.channel,pages:data.pages})
      } catch { if(!controller.signal.aborted)setState({kind:"error"}) }
    }
    void load()
    return ()=>controller.abort()
  },[brandId,intentId,retry])

  const channel="channel" in state ? state.channel : null
  const linkedin=channel==="linkedin"
  const pages=state.kind==="ready"?state.pages:[]
  const names=new Map<string,number>()
  for(const p of pages)names.set(p.name,(names.get(p.name)??0)+1)
  const single=pages.length===1
  const page=single?pages[0]:pages.find(p=>p.id===selected)
  async function confirm(){
    if(!page||busy)return
    setBusy(true)
    try {
      const res=await fetch("/api/social/connections/select-page",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({intentId,pageId:page.id})})
      if(!res.ok){
        const data=await res.json()
        const notice=connectionNotice(data?.code)
        setState(notice?{kind:"notice",message:notice}:{kind:res.status===401?"session":data.code==="invalidFlow"?"expired":"error"})
        setBusy(false)
        return
      }
      window.location.replace(home+(home.includes("?")?"&":"?")+"connection=connected")
    } catch { setState({kind:"error"});setBusy(false) }
  }

  return <section className="social-card social-picker" aria-label="სოციალური ანგარიშის დაკავშირება">
    <header>{channel&&<NetworkIcon channel={channel}/>}<div>
      {channel&&<span className="social-kicker">{linkedin?"LinkedIn":"Facebook"} · ბოლო ნაბიჯი</span>}
      <h2>{state.kind!=="ready"?"ანგარიშის დადასტურება":linkedin?
        (single?"დავაკავშიროთ ეს ანგარიში?":"სად გამოვაქვეყნოთ პოსტები?"):
        (single?"დავაკავშიროთ ეს გვერდი?":"რომელი გვერდი დავაკავშიროთ?")}</h2>
    </div></header>
    {state.kind==="loading"&&<p role="status">ანგარიშები იტვირთება…</p>}
    {state.kind==="ready"?<>
      <p>{linkedin?(single?"დაადასტურე LinkedIn-ის ანგარიში":"აირჩიე LinkedIn-ის ერთი ანგარიში"):(single?"დაადასტურე Facebook-ის გვერდი":"აირჩიე Facebook-ის ერთი გვერდი")}{brandName?<> ბრენდისთვის „{brandName}“</>:null}.</p>
      {single?<div className="social-page social-only"><b>{page?.name}</b>{page&&page.kind&&<small>{choiceLabel(page)}</small>}</div>:
        <fieldset disabled={busy} className="social-pages"><legend>{linkedin?"პროფილი ან კომპანიის გვერდი":"აირჩიე ერთი გვერდი"}</legend>
          {pages.map(p=><label key={p.id} className="social-page">
            <input type="radio" name="destination" value={p.id} checked={p.id===selected} onChange={()=>setSelected(p.id)}/>
            <span>{p.name}{p.kind&&<small>{choiceLabel(p)}</small>}{(names.get(p.name)??0)>1&&<small>ID · {p.id}</small>}</span>
          </label>)}
        </fieldset>}
      <div className="social-actions">
        <button className="social-primary" type="button" disabled={!page||busy} onClick={()=>void confirm()}>{busy?"ვაკავშირებთ…":single?"დიახ, დააკავშირე":linkedin?"არჩეული ანგარიშის დაკავშირება":"არჩეული გვერდის დაკავშირება"}</button>
        {!busy&&<Link href={home} replace prefetch={false}>უკან დაბრუნება</Link>}
      </div>
      <details className="social-help"><summary>საჭირო გვერდს ვერ ხედავ?</summary>
        <p>{linkedin?"გადაამოწმე, რომ LinkedIn-ში შესული პროფილით კომპანიის გვერდს მართავ. სხვა პროფილის გამოსაყენებლად დაუბრუნდი კავშირებს და თავიდან დაიწყე.":"დაბრუნდი კავშირებში და ხელახლა გადადი Facebook-ზე. შედი გვერდის მართვის უფლების მქონე პროფილით და მონიშნე სასურველი გვერდი."}</p>
      </details>
    </>:<>
      {state.kind!=="loading"&&<p className="social-alert" role="alert">
        {state.kind==="notice"?state.message:
          state.kind==="session"?"სესია დასრულდა. ხელახლა შედი UNDA-ში და დაიწყე დაკავშირება.":
          state.kind==="expired"?"არჩევის დრო ამოიწურა ან ეს ნაბიჯი უკვე დასრულდა. დაუბრუნდი კავშირებს და გადაამოწმე სტატუსი.":
          state.kind==="missing"&&linkedin?"LinkedIn-იდან ანგარიშები არ მიგვიღია. გადაამოწმე პროფილი და კომპანიის გვერდის მართვის უფლება.":
          state.kind==="missing"?"Facebook-იდან გვერდები არ მიგვიღია. გადაამოწმე, რომ გვერდის მართვის უფლება გაქვს და ავტორიზაციისას მონიშნე სასურველი გვერდი.":
          state.kind==="mismatch"?"ამჟამად სხვა ბრენდი გაქვს არჩეული. დაბრუნდი კავშირებში და აირჩიე სწორი ბრენდი.":
          "კავშირის სტატუსი ვერ გადავამოწმეთ. სცადე გვერდების ხელახლა ჩატვირთვა ან შეამოწმე კავშირები."}
      </p>}
      <div className="social-actions">
        {state.kind==="error"&&<button type="button" className="social-primary" onClick={()=>{setSelected("");setState({kind:"loading"});setRetry(n=>n+1)}}>ხელახლა ჩატვირთვა</button>}
        <Link href={home} replace prefetch={false}>კავშირებზე დაბრუნება</Link>
      </div>
    </>}
  </section>
}
