import { companyLabel, marketTitle } from "../../blueprints/social/brand-discovery/market-position"
import { coverageNames, depthNames, factorNames } from "../../blueprints/social/brand-discovery/market-depth"
import { positionLabels } from "../../blueprints/social/brand-discovery/markets"
import { publicSourceUrl } from "../../blueprints/social/brand-discovery/public-source-url"
import type { DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import type { StrategyCouncil } from "../../blueprints/social/strategy/council"
import type { Snapshot } from "../preview/website"

type MaterialStudy = Pick<DiscoveryPayload, "sources"|"evidence"|"understanding"|"sourceWarnings"|"marketReview">
export type Materials = {
  name: string
  notes: string
  website: string
  created: string
  observed: string | null
  site: Snapshot | null
  study: { revision:number; at:string; status:string; payload:MaterialStudy } | null
  correction: { revision:number; at:string; body:string } | null
  originals: { id:string; title:string; at:string; kind:string }[]
}
export type MaterialView = {
  version:string; body:string; markdown:string; growth:string | null
  previous: { revision:number; at:string; body:string }[]
}

// All text in this file is data, including the founder's notes. Do not emit
// active HTML, remote embeds or an arbitrary link from a copied page.
const clean=(s:string)=>s.replace(/\s+/gu," ").trim().replace(/[\\`*_<>[\]#!|]/gu,"\\$&")
function link(s:string) {
  try {
    const url=new URL(s)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return ""
    return "<"+url.href.replaceAll(">","%3E")+">"
  } catch { return "" }
}
function date(iso:string) {
  return new Date(iso).toLocaleDateString("en-CA",{timeZone:"Asia/Tbilisi"})
}

export function materialDocument(m:Materials):string {
  const parts=["# "+clean(m.name)+" · ბრენდის სამუშაო ჩანაწერი"]
  const study=m.study, c=m.correction
  const updated=[m.created,study?.at,m.observed,c?.at,...m.originals.map(r=>r.at)].filter((s):s is string=>!!s).sort().at(-1)!
  parts.push("განახლდა "+date(updated)+" · კვლევის ვერსია "+(study?.revision??0)+" · მფლობელის შესწორება "+(c?.revision??0))
  parts.push("შიდა სამუშაო მასალა. ნიმუშად გამოყენებას და საჯაროდ გავრცელებას ცალ-ცალკე ვათანხმებთ. აქ მითითებული ფასი, მარაგი და ვადა გამოქვეყნებამდე გადაამოწმეთ.")
  if(c?.body) {
    parts.push("## მფლობელის დაზუსტება · "+date(c.at))
    parts.push(c.body.split("\n").map(line=>"> "+clean(line)).join("\n"))
    parts.push("მითითებულ საკითხებზე ამ დაზუსტებას ვეყრდნობით. თავდაპირველი წყაროები შედარებისთვის რჩება.")
  }
  parts.push("## ბრენდის პროფილი · "+date(m.created))
  parts.push([clean(m.name),clean(m.notes),m.website ? link(/^https?:/i.test(m.website)?m.website:"https://"+m.website) : ""].filter(Boolean).join("\n\n"))
  if(m.site&&m.observed){
    parts.push("## საიტზე ნანახი · "+date(m.observed))
    parts.push([m.site.name,m.site.description,...m.site.topics].filter(Boolean).map(clean).concat(link(m.site.url)).join("\n\n"))
  }
  const u=study?.payload.understanding
  if (study&&u) {
    parts.push("## გუნდის შეფასება · "+date(study.at)+(study.status==="confirmed"?" · შეთანხმებული საფუძველი":" · განსახილველი"))
    parts.push([u.summary,u.businessModel,u.positioning,u.valueProposition].filter(Boolean).map(clean).join("\n\n"))
    const sources=new Map(study.payload.sources.map(s=>[s.key,s]))
    const rows=study.payload.evidence.flatMap(e=>{
      const s=sources.get(e.sourceKey)
      if(!s || !e.exactExcerpt || !s.text.includes(e.exactExcerpt)) return []
      const reference=[clean(s.title),clean(s.key),date(s.capturedAt),s.url&&link(s.url)].filter(Boolean).join(" · ")
      return ["- **"+clean(e.key)+"** · "+clean(e.statement)+"\n  - "+reference+"\n  - ამონარიდი — „"+clean(e.exactExcerpt)+"“"]
    })
    if(rows.length)parts.push("## მიგნებები და პირველწყაროები",rows.join("\n"))
    if(u.voice?.principles.length)parts.push("## გუნდის დასკვნა მეტყველებაზე",u.voice.principles.map(line=>"- "+clean(line)).join("\n"))
    const market=study.payload.marketReview
    if (market) {
      const names = new Map<string, string>()
      for (const [kind, label] of [["local","ადგილობრივი ალტერნატივები"],["international","საერთაშორისო მაგალითები"]] as const) {
        const rows = market[kind].map((peer, i) => {
          const id = peer.identity, position = peer.position
          const title = marketTitle(peer)
          names.set(kind + (i+1), clean(title))
          const proof = publicSourceUrl(id?.companyUrl ?? null)
          const lines = [[clean(title),clean(peer.offer),clean(peer.price??"ფასი არ ჩანს"),clean(peer.contrast),link(peer.url)].join(" · ")]
          const company = id && companyLabel(id)
          if (company && proof) lines.push(clean(company) + " · " + link(proof))
          else if (id && market.markets?.length) lines.push("ამ წყაროებით საიტის მფლობელი და მიმწოდებელი ვერ დავადგინეთ.")
          if (position?.audience) lines.push("სავარაუდო აუდიტორია — " + clean(position.audience))
          if (position?.appeal) lines.push("მიმართვა — " + clean(position.appeal))
          if (position?.acquisition) lines.push("როგორ პოულობენ შეთავაზებას — " + clean(position.acquisition))
          return "- " + lines.join("\n  - ")
        })
        if (rows.length) parts.push("## " + label + " · " + date(market.checkedAt), rows.join("\n"))
      }
      const pairs = (market.comparisons ?? []).flatMap(pair => {
        const a = names.get(pair.first), b = names.get(pair.second)
        if (!a || !b) return []
        return ["- " + a + " / " + b + " — " + positionLabels[pair.assessment] + ". " + clean(pair.reason) + " " + clean(pair.nextCheck)]
      })
      if (pairs.length) parts.push("## მყიდველის არჩევანი · შესამოწმებელი ვარაუდები", pairs.join("\n"))
      const markets = market.markets ?? []
      if (markets.length) {
        parts.push("## ბაზრები და კვლევის სიღრმე", "შეფასებები სამუშაო ვარაუდებია. კვლევის სიღრმე გაყიდვების მოცულობას ან ბიზნესის პრიორიტეტს არ განსაზღვრავს.")
        const offers = new Map(u.offers.map((o,i) => ["o" + (i+1),clean(o.name)]))
        const titles = new Map(markets.map(m => [m.key,clean(m.name)]))
        const list = (keys:string[], index:Map<string,string>) => keys.flatMap(k => index.get(k) ?? []).join(", ")
        for (const m of markets) {
          const lines = [
            "შეთავაზებები — " + list(m.offers,offers),
            m.supports.length && "თანმხლები პირობები — " + list(m.supports,offers),
            m.affects.length && "შესაძლო გავლენა სხვა არჩევანზე — " + list(m.affects,titles),
            "დაგეგმილი კვლევა — " + depthNames[m.plannedDepth] + ". " + clean(m.why),
            "ჩატარებული კვლევა — " + depthNames[m.depth] + ". " + coverageNames[m.coverage] + ".",
            m.evidence.length && "შედარების საფუძველი — " + list(m.evidence,names),
            ...Object.entries(factorNames).map(([key,label]) => label + " — " + clean(m.factors[key as keyof typeof factorNames] ?? "უცნობია")),
          ]
          const d = m.investigation, url = publicSourceUrl(d?.trendUrl ?? null)
          if (d && url) lines.push("კვლევის მიგნება — " + clean(d.trend) + " " + link(url),
            "მყიდველის ამოცანა — " + clean(d.unmetNeed),
            "ვარაუდი — " + clean(d.hypothesis), "რა უარყოფდა ვარაუდს — " + clean(d.counterEvidence))
          lines.push("შემდეგი შემოწმება — " + clean(m.nextCheck))
          parts.push("### " + clean(m.name), clean(m.need), lines.filter(Boolean).map(line => "- " + line).join("\n"))
        }
      }
    }
    const issues=[...study.payload.sourceWarnings,...u.openQuestions.map(q=>q.question+" "+q.whyItMatters)]
    if(issues.length)parts.push("## ღია საკითხები",issues.map(line=>"- "+clean(line)).join("\n"))
  } else parts.push("კვლევის დასკვნა ჯერ არ გვაქვს. ბრენდის პროფილისა და არსებული წყაროების განახლება უკვე შეიძლება.")
  if(m.originals.length)parts.push("## ბოლო მასალები",m.originals.map(row=>"- "+[row.kind,clean(row.title),date(row.at),row.id].join(" · ")).join("\n"))
  return parts.join("\n\n")+"\n"
}

export function growthDocument(name:string, council:StrategyCouncil | null, status:string):string | null {
  const g=council?.growth
  if(!g || !council?.asOf || !council.decision) return null
  const body=["# "+clean(name)+" · სოციალური ქსელების აუდიტორია და ზრდა",
    date(council.asOf)+" · "+(status==="approved"?"სტრატეგია შეთანხმებულია":"სტრატეგია განსახილველია"),
    "ეს რეკომენდაცია თანხის დახარჯვის უფლებას არ იძლევა.",
    "## ვის მივმართავთ",clean(g.audience),g.byChannel.map(x=>"- "+x.channel+" · "+clean(x.audience)).join("\n"),
    "## მიზანი და შუალედური შედეგები",clean(g.pathway),clean(g.milestones),clean(g.measurement),
    "## საწყისი შეფასება", "ცდისთვის — "+clean(g.trialSpend),"მთლიანი მიზნისთვის — "+clean(g.goalSpend)]
  if(council.challenges)body.push("## დამოუკიდებელი შეფასება",clean(council.challenges.weakPoint),clean(council.challenges.lowerCost))
  const choice = council.decision.marketPriority
  if (choice) {
    body.push(choice.marketKey ? "## რომელ მიმართულებას ვანიჭებთ უპირატესობას" : "## როგორ ვირჩევთ მიმართულებას",
      clean(choice.reason), "როგორ შევამოწმებთ — " + clean(choice.test), "როდის შევცვლით არჩევანს — " + clean(choice.reconsiderIf))
    if (choice.ownerQuestion) body.push("დასაზუსტებელი საკითხი — " + clean(choice.ownerQuestion))
  }
  const check = council.investigation
  if (check?.stage === "considered" || check?.stage === "unreviewed") {
    const {answer} = check
    body.push("## დამატებითი კვლევა · " + date(check.asOf), clean(check.request.question))
    if (check.stage === "unreviewed") body.push(answer.sources.length
      ? "საწყისი რეკომენდაცია კვლევის ახალი შედეგების შეფასებამდე მომზადდა."
      : "დამატებითი კვლევით პასუხი ვერ გადავამოწმეთ. რეკომენდაცია საწყის მასალას ეყრდნობა.")
    if (answer.status === "inconclusive") body.push("მოძიებული მასალა საბოლოო პასუხს ვერ გვაძლევს.")
    if (answer.assessment) body.push(clean(answer.assessment))
    if (answer.status !== "unavailable" && answer.limits) body.push(clean(answer.limits))
    const findings = answer.sources.flatMap(item => {
      const url = publicSourceUrl(item.url)
      return url ? ["- " + clean(item.observation) + " · " + link(url)] : []
    })
    if (findings.length) body.push(findings.join("\n"))
  }
  body.push("## დირექტორის რეკომენდაცია",clean(council.decision.spend),clean(council.decision.reviewWhen))
  return body.join("\n\n")+"\n"
}
