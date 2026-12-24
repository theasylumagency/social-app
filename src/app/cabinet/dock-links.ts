import { navigation } from "../../lib/brand/access"
import type { DockLink } from "./report-dock"

const icons = {
  overview:"overview", research:"content", brand:"brand", strategy:"target", week:"week", content:"edit",
  results:"results", connections:"connections", subscription:"wallet", account:"settings",
} as const
// The bottom bar holds four everyday sections. The rest move to its last button.
const freeDaily = new Set(["overview","brand","strategy","week"])
const daily = new Set(["overview","week","content","results"])

export function cabinetLinks(tab:string,paid:boolean,choice="",hasStudy=true,sample=false):DockLink[]{
  const links:DockLink[]=navigation(paid,hasStudy).map(([key,label])=>({
    text:key==="week"&&sample&&!paid?"პოსტი და იდეები":label,
    key,icon:icons[key],
    href:key==="account"?"/account":"/cabinet?tab="+key+choice,
    current:key===(tab==="research"?"brand":tab),
    more:key==="account"||(paid?!daily.has(key):hasStudy&&!freeDaily.has(key)),
    ...(key==="week"?{short:sample&&!paid?"იდეები":"კვირა"}:key==="overview"?{short:"მთავარი"}:{}),
  }))
  links.push({key:"usage",text:"გამოყენება",icon:"spark",href:"/cabinet?tab=usage",current:tab==="usage",more:true})
  return links
}
