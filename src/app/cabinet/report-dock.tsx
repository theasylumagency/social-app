import Link from "next/link"
import { useEffect } from "react"
import { cabinetLinks } from "./dock-links"
import { Icon, type IconName } from "../workspace/icons"
import "./report-dock.css"

export type DockLink={key:string;href:string;text:string;icon:IconName|"wallet";short?:string;current?:boolean;more?:boolean;badge?:number}
// Without links this is the free study, where the current section is the report itself.
export type DockOptions={name:string;links?:DockLink[];home?:string;area?:string}
type Props=DockOptions & {logo:React.ReactNode;theme:React.ReactNode;signOut:React.ReactNode}

function DockIcon({name}:{name:DockLink["icon"]}){
  if(name!=="wallet")return <Icon name={name}/>
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20M6 15h3"/>
  </svg>
}

const studyLinks=():DockLink[]=>cabinetLinks("brand",false)

// The shared cookie panel is mounted independently on document.body.
// Keep the launcher below the report while the expanded dialog stays fixed.
function useCookieLauncher(){
  useEffect(()=>{
    if(typeof ResizeObserver==="undefined")return
    let host:HTMLElement|null=null
    const observer=new ResizeObserver(([entry])=>{
      if(entry&&host)host.toggleAttribute("data-report-inline",entry.contentRect.height<70)
    })
    function observe(){
      host=document.getElementById("unda-choices")
      if(host)observer.observe(host)
    }
    if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",observe)
    else observe()
    return ()=>{
      document.removeEventListener("DOMContentLoaded",observe)
      observer.disconnect()
      host?.removeAttribute("data-report-inline")
    }
  },[])
}

function Entry({link}:{link:DockLink}){
  const body=<>
    <DockIcon name={link.icon}/>
    <span className={link.short?"dock-long":undefined}>{link.text}</span>
    {link.short&&<span className="dock-short">{link.short}</span>}
    {!!link.badge&&<span className="dock-badge" aria-label={link.badge+" მოლოდინში"}>{link.badge}</span>}
  </>
  const current=link.current?"page" as const:undefined
  return link.href.startsWith("#")?<a href={link.href} aria-current={current}>{body}</a>:
    <Link href={link.href} aria-current={current}>{body}</Link>
}

export function ReportDock({name,logo,theme,signOut,links=studyLinks(),area}:Props){
  useCookieLauncher()
  const initials=name.trim().split(/\s+/).slice(0,2).map(word=>[...word][0]).join("")
  const main=links.filter(link=>link.key!=="account"&&link.key!=="usage")
  const usage=links.find(link=>link.key==="usage")
  const extra=main.filter(link=>link.more)
  const account=links.find(link=>link.key==="account")
  return <footer className="report-dock" data-main={main.length-extra.length}>
    <div className="report-dock-inner">
      <div className="dock-home">{logo}{area&&<span className="dock-area">{area}</span>}</div>
      <nav aria-label={area??"პირადი კაბინეტი"}>
        {main.map(link=><span key={link.key} className={link.more?"dock-item dock-extra":"dock-item"}><Entry link={link}/></span>)}
      </nav>
      <div className="dock-tools">
        {theme}
        <button type="button" className="dock-account" popoverTarget="report-account" aria-label={extra.length?"სხვა გვერდები და ანგარიში":"ჩემი ანგარიში"} title="ანგარიში და გამოსვლა"
          data-current={!!account?.current||!!usage?.current||extra.some(link=>link.current)||undefined}>
          <span className="dock-avatar" aria-hidden="true">{initials}</span>
          <span className="dock-long" dir="auto">{name}</span>
          <Icon name="down"/>
          <span className="dock-short">{extra.length?"მეტი":"ანგარიში"}</span>
        </button>
        <div className="dock-panel" id="report-account" popover="auto">
          <strong dir="auto">{name}</strong>
          {!!extra.length&&<div className="dock-panel-extra">{extra.map(link=><Entry key={link.key} link={link}/>)}</div>}
          {usage&&<Entry link={usage}/>}
          {account&&<Entry link={account}/>}
          <div className="dock-color"><span>ფერის თემა</span>{theme}</div>
          <div className="dock-exit">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5"/>
            </svg>
            {signOut}
          </div>
        </div>
      </div>
    </div>
  </footer>
}
