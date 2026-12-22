import Link from "next/link"
import { useEffect } from "react"
import { navigation } from "../../lib/brand/access"
import { Icon } from "../workspace/icons"

export type DockOptions={name:string}
type Props=DockOptions & {logo:React.ReactNode;theme:React.ReactNode;signOut:React.ReactNode}

function DockIcon({name}:{name:string}){
  if(name==="overview")return <Icon name="overview"/>
  if(name==="research")return <Icon name="content"/>
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20M6 15h3"/>
  </svg>
}

// The shared cookie panel is mounted independently on document.body.
// Only move its small launcher into the policy area. Leave the dialog fixed.
function usePolicyLauncher(){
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

export function ReportDock({name,logo,theme,signOut}:Props){
  usePolicyLauncher()
  const initials=name.trim().split(/\s+/).slice(0,2).map(word=>[...word][0]).join("")
  const links=navigation(false)
  return <footer className="report-dock">
    <div className="report-dock-inner">
      {logo}
      <nav aria-label="პირადი კაბინეტი">
        {links.map(([key,text])=>key==="research"?
          <a key={key} href="#brief" aria-current="page">
            <DockIcon name={key}/><span className="dock-long">{text}</span><span className="dock-short">კვლევა</span>
          </a>:key!=="account"&&<Link key={key} href={"/cabinet?tab="+key}>
            <DockIcon name={key}/>{text}
          </Link>)}
      </nav>
      <div className="dock-tools">
        {theme}
        <button type="button" className="dock-account" popoverTarget="report-account" aria-label="ჩემი ანგარიში" title="ანგარიში და გამოსვლა">
          <span className="dock-avatar" aria-hidden="true">{initials}</span>
          <span className="dock-long" dir="auto">{name}</span>
          <Icon name="down"/>
          <span className="dock-short">ანგარიში</span>
        </button>
        <div className="dock-panel" id="report-account" popover="auto">
          <strong dir="auto">{name}</strong>
          {links.map(([key,text])=>key==="account"&&<Link key={key} href="/account"><Icon name="settings"/>{text}</Link>)}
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
