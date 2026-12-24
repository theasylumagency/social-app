import { navigation } from "../../lib/brand/access"
import type { DockLink } from "./report-dock"

const icons = {
  overview:"overview", research:"content", brand:"brand", strategy:"target", week:"week", content:"edit",
  results:"results", connections:"connections", subscription:"wallet", account:"settings",
} as const
// The bottom bar holds four everyday sections. The rest move to its last button.
const freeDaily = new Set(["overview","brand","strategy","week"])
const daily = new Set(["overview","week","content","results"])

export function cabinetLinks(tab:string,paid:boolean,choice="",hasStudy=true):DockLink[]{
  return navigation(paid,hasStudy).map(([key,text])=>({
    key,text,icon:icons[key],
    href:key==="account"?"/account":"/cabinet?tab="+key+choice,
    current:key===(tab==="research"?"brand":tab),
    more:key==="account"||(paid?!daily.has(key):hasStudy&&!freeDaily.has(key)),
    ...(key==="week"?{short:"კვირა"}:key==="overview"?{short:"მთავარი"}:{}),
  }))
}
