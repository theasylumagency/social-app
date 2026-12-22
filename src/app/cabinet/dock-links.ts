import { navigation } from "../../lib/brand/access"
import type { DockLink } from "./report-dock"

const icons = {
  overview:"overview", research:"content", brand:"brand", strategy:"target", week:"week", content:"edit",
  results:"results", connections:"connections", subscription:"wallet", account:"settings",
} as const
// The bottom bar holds four everyday sections. The rest move to its last button.
const daily = new Set(["overview","week","content","results"])

export function cabinetLinks(tab:string,paid:boolean,choice=""):DockLink[]{
  return navigation(paid).map(([key,text])=>({
    key,text,icon:icons[key],
    href:key==="account"?"/account":key==="research"?(choice?"/research?"+choice.slice(1):"/research"):"/cabinet?tab="+key+choice,
    current:key===tab,
    more:key==="account"||(paid&&!daily.has(key)),
    ...(key==="week"?{short:"კვირა"}:key==="research"?{short:"კვლევა"}:{}),
  }))
}
