"use client"
import { createContext, useContext, useSyncExternalStore } from "react"
import { SignOutButton } from "../account/account-controls"
import { ReportDock, type DockOptions } from "./report-dock"

const options = [["auto","სისტემის მიხედვით"],["light","ღია თემა"],["dark","მუქი თემა"]] as const
type Mode = typeof options[number][0]
function current():Mode {
  const v=document.cookie.match(/(?:^|;\s*)unda-theme=(light|dark)(?:;|$)/)?.[1]
  return v==="dark"||v==="light"?v:"auto"
}
function subscribe(notify:()=>void) {
  const events=["unda-theme","pageshow","focus"]
  events.forEach(e=>window.addEventListener(e,notify))
  return ()=>events.forEach(e=>window.removeEventListener(e,notify))
}
function choose(mode:Mode) {
  document.cookie="unda-theme="+mode+"; Path=/; SameSite=Lax; Max-Age="+(mode==="auto"?0:31536000)+(location.protocol==="https:"?"; Secure":"")
  window.dispatchEvent(new Event("unda-theme"))
}
// The live cabinet frame belongs to the Accounting overlay, so it stays as it is.
// A page places CabinetDock inside it and picks up the logo and theme from here.
const Tools=createContext<{logo:React.ReactNode;theme:React.ReactNode}|null>(null)
export function CabinetDock(options:DockOptions){
  const tools=useContext(Tools)
  return tools&&<ReportDock {...options} {...tools} signOut={<SignOutButton/>}/>
}
export function CabinetShell({initial,header,children,dock}:{initial:string;header:React.ReactNode;children:React.ReactNode;dock?:DockOptions|null}){
  const mode=useSyncExternalStore(subscribe,current,()=>initial)
  const logo=<a href={dock?.home??"/cabinet"} aria-label="UNDA მთავარი გვერდი" className="unda-logo">UNDA</a>
  const theme=<div className="cab-theme" role="group" aria-label="ფერის თემა">
    {options.map(([id,label])=><button key={id} type="button" title={label} aria-label={label} aria-pressed={mode===id} onClick={()=>choose(id)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {id==="light"?<><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/></>:
        id==="dark"?<path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/>:<><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M12 17v3m-4 0h8"/></>}
      </svg>
    </button>)}
  </div>
  return <div className={dock?.links?"cab cab-wide":dock?"cab cab-reading":"cab"} data-theme={mode}>
    {!dock&&<header className="cab-top">{logo}{theme}{header}</header>}
    <Tools.Provider value={{logo,theme}}>{children}</Tools.Provider>
    {dock&&<ReportDock {...dock} logo={logo} theme={theme} signOut={header}/>}
  </div>
}
