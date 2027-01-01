"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import type { ConnectionAccountView } from "../../application/social-connections/view"
import type { PageChoice } from "../../application/social-connections/connection-flow"
import { connectionNotice } from "../../application/social-connections/connection-notice"
import { Icon } from "./icons"

type Channel = ConnectionAccountView["channel"]
const networkTitle = { facebook: "Facebook გვერდი", instagram: "Instagram ანგარიში", linkedin: "LinkedIn პროფილი ან გვერდი" }
type Props = {
  directFacebook?: {name:string;href:string;csrf?:string}|null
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

export function ConnectionChoices({ directFacebook:fb, directInstagram:ig, accounts, available, busy, disabled, onLinkedIn, onFacebook, facebookBusy }:
  Pick<Props,"directFacebook"|"directInstagram"|"accounts"|"available"> & {
    busy:boolean; disabled:boolean; onLinkedIn:()=>void; onFacebook:()=>void; facebookBusy:boolean
  }) {
  const legacy=(channel:Channel)=>accounts.some(a=>a.connected&&a.channel===channel)
  const linkedIn=!legacy("linkedin")
  return <div className="social-grid">
    {(!legacy("facebook")||fb?.name)&&<section className="social-card social-start">
      <header><NetworkIcon channel="facebook"/><h2>Facebook გვერდი</h2></header>
      {fb?.name?<><strong>{fb.name}</strong><span className="social-success">დაკავშირებულია</span>
        <a className="social-primary" href={fb.href}>Facebook-ის კავშირის მართვა →</a></>:
        fb?.csrf?<>
          <p>Facebook-ზე აირჩიე გვერდი და მისი ბიზნესპორტფელი. თუ წინა არჩევანს გთავაზობს, ახალი გვერდის დასამატებლად აირჩიე „Edit settings“.</p>
          <p>სხვა ბრენდებისთვის საჭირო გვერდები, ანგარიშები და ბიზნესპორტფელები მონიშნული დატოვე.</p>
          <details className="social-provider"><summary>რა ნებართვებს ითხოვს UNDA?</summary>
            <p>Meta-ს ნებართვები მოიცავს ბიზნესის მართვას, გვერდის მასალების წაკითხვას, პოსტების შექმნას, შეცვლასა და წაშლას, ასევე კომენტარების წაშლას.</p>
            <p>UNDA ბიზნესის მართვის უფლებას მხოლოდ პორტფელისა და მისი გვერდების სანახავად იყენებს. ვკითხულობთ გვერდის სტატისტიკას, რეაქციებისა და კომენტარების რაოდენობას. კომენტარების ტექსტსა და ავტორების ვინაობას არ ვითხოვთ.</p>
            <p>პოსტს მხოლოდ შენი დადასტურებით გამოვაქვეყნებთ. პოსტებსა და კომენტარებს არ ვშლით და რეკლამას არ ვუშვებთ.</p>
          </details>
          <button className="social-primary" type="button" onClick={onFacebook} disabled={disabled} aria-busy={facebookBusy}>
            {facebookBusy?"გადაგიყვანთ…":"Facebook-ის დაკავშირება ↗"}
          </button>
        </>:
        <p role="status">Facebook-ის პირდაპირი კავშირი ამ ბრენდისთვის ჯერ მიუწვდომელია.</p>}
    </section>}
    {(!legacy("instagram")||ig?.connected)&&<section className="social-card social-start">
      <header><NetworkIcon channel="instagram"/><h2>Instagram ანგარიში</h2></header>
      {ig?.connected?<><strong>@{ig.username}</strong><span className="social-success">დაკავშირებულია</span></>:
        <p>დააკავშირე ბრენდის Facebook გვერდზე მიბმული პროფესიული Instagram ანგარიში{ig?.username?" @"+ig.username:""}. Instagram-ის ნებართვას ცალკე დაადასტურებ.</p>}
      {!ig?<p role="status">Instagram-ის პირდაპირი კავშირი ამ ბრენდისთვის ჯერ მიუწვდომელია.</p>:
        fb?.name?<a className="social-primary" href={ig.href}>{ig.connected?"Instagram-ის კავშირის მართვა":"Instagram-ის დაკავშირება"} →</a>:
        <p>ჯერ დააკავშირე Facebook გვერდი.</p>}
    </section>}
    {linkedIn&&<section className="social-card social-start">
      <header><NetworkIcon channel="linkedin"/><h2>LinkedIn პროფილი ან გვერდი</h2></header>
      <p>შედი პირადი პროფილით. აირჩიე შენი პროფილი ან კომპანიის გვერდი, რომლის მართვის უფლებაც გაქვს.</p>
      {available?<button className="social-primary" type="button" onClick={onLinkedIn} disabled={disabled} aria-busy={busy}>
        {busy?"გადაგიყვანთ…":"LinkedIn-ის დაკავშირება ↗"}
      </button>:<p role="status">LinkedIn-ის დაკავშირება დროებით მიუწვდომელია.</p>}
    </section>}
  </div>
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
          account.linkedInKind==="member"?"LinkedIn პირადი პროფილი":networkTitle[account.channel]}{account.channel!=="linkedin"&&" · წინა კავშირი"}</span>
        <h2>{account.name}</h2>
      </div>
      <span className="social-success"><Icon name="check"/>დაკავშირებულია</span>
    </header>
    {account.channel==="linkedin"?<p>{brandName ? <>ბრენდი „{brandName}“</> : "შენი ბრენდი"} უკვე დაუკავშირდა ამ ანგარიშს.</p>:
      <p>ეს კავშირი Zernio-ს მეშვეობით მუშაობს. Meta-სთან პირდაპირ დასაკავშირებლად ჯერ გადაამოწმე დაგეგმილი პოსტები. ძველი კავშირის გათიშვის შემდეგ აქ ახალი კავშირის შექმნას შეძლებ.</p>}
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
      <p id={title+"-copy"}>გაითიშება მხოლოდ ეს კავშირი. შენახული ჩანაწერები და კავშირის ისტორია შენთან დარჩება.</p>
      <div className="social-actions">
        <button type="button" className="social-primary" onClick={()=>dialog.current?.close()}>კავშირის დატოვება</button>
        <button type="button" className="social-danger" disabled={disabled} onClick={()=>{dialog.current?.close();onDisconnect()}}>დიახ, გათიშე</button>
      </div>
    </dialog>
  </section>
}

export function ConnectionsClient({ directFacebook, directInstagram, brandId, brandName, accounts, available, canStart=true, intentId, outcome, home="/workspace/connections" }: Props) {
  const router = useRouter()
  const [starting, setStarting] = useState<Channel|null>(null)
  const [disconnecting, setDisconnecting] = useState<string|null>(null)
  const [message, setMessage] = useState(connectionNotice(outcome) ?? (outcome==="failed"?"კავშირი ვერ დადასტურდა. სცადე თავიდან და გადაამოწმე, რომელ ანგარიშს აძლევ წვდომას.":""))
  const active = accounts.filter(a=>a.connected)
  const offerLinkedIn=canStart&&!active.some(a=>a.channel==="linkedin")
  const locked = !!starting || !!disconnecting
  const disabled = !available || locked
  const openingFacebook=useRef(false)
  useEffect(()=>{
    // Coming back with the browser Back button may restore the pre-redirect UI.
    const resume = (event: PageTransitionEvent) => { if(event.persisted) {openingFacebook.current=false;setStarting(null);router.refresh()} }
    window.addEventListener("pageshow",resume)
    return ()=>window.removeEventListener("pageshow",resume)
  },[router])

  async function startFacebook() {
    if(locked||openingFacebook.current||!canStart||!directFacebook?.csrf||directFacebook.name)return
    openingFacebook.current=true
    setStarting("facebook")
    setMessage("")
    try {
      const response=await fetch(directFacebook.href,{method:"POST",redirect:"error",cache:"no-store",
        body:new URLSearchParams({action:"connections",csrf:directFacebook.csrf}),signal:AbortSignal.timeout(25000)})
      if(!response.ok)throw Error()
      const dest=new URL((await response.json()).url)
      if(dest.origin!=="https://www.facebook.com"||dest.username||dest.password||dest.hash||
        !/^\/v[1-9]\d*\.0\/dialog\/oauth$/.test(dest.pathname)||
        dest.searchParams.get("redirect_uri")!=="https://app.unda.pro/api/meta/callback")throw Error()
      window.location.assign(dest.href)
    }catch{
      openingFacebook.current=false
      setStarting(null)
      setMessage("Facebook-ის ავტორიზაცია ვერ გაიხსნა. განაახლე გვერდი და სცადე ხელახლა.")
    }
  }

  async function startLinkedIn() {
    if(disabled||!offerLinkedIn)return
    setStarting("linkedin")
    setMessage("")
    try {
      const response=await fetch("/api/social/connections/linkedin",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({brandId})})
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
    {canStart&&<ConnectionChoices directFacebook={directFacebook??null} directInstagram={directInstagram??null}
      accounts={accounts} available={available} disabled={locked} busy={starting==="linkedin"} onLinkedIn={()=>void startLinkedIn()}
      facebookBusy={starting==="facebook"} onFacebook={()=>void startFacebook()}/>}
    <div className="social-foot"><Icon name="info"/><div>
      <p>დაკავშირებისას არაფერი გამოქვეყნდება. <Link href="/privacy">როგორ ვიყენებთ მონაცემებს</Link></p>
      {offerLinkedIn&&available&&<details className="social-provider">
        <summary>რატომ ჩანს სხვა სახელი LinkedIn-ის დაკავშირებისას?</summary>
        <p>LinkedIn-ს Zernio-ს დახმარებით ვუკავშირდებით. Facebook-სა და Instagram-ს პირდაპირ Meta-ს მეშვეობით დააკავშირებ. სანამ წვდომას დაადასტურებ, გადაამოწმე არჩეული ანგარიში და ნებართვები.</p>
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
