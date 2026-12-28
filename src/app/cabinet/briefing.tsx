import Link from "next/link"
import { shift } from "../../application/analytics/brand-overview"
import type { BriefingData } from "../../infrastructure/postgres/cabinet-briefing-store"
import type { FreeStudy } from "../../lib/brand/free-study"
import type { StudyPlacement } from "../../lib/brand/initial-study"
import { networks, shortDate } from "../../lib/brand/strategy"
import { formats } from "../../lib/brand/week"

function dates(start:string){
  const end=shift(start,6)
  return shortDate(start)+" – "+shortDate(end)+", "+end.slice(0,4)
}

function Idea({item}:{item:StudyPlacement}){
  return <>
    <h3>{item.title}</h3>
    <p><time dateTime={item.date}>{shortDate(item.date)}</time> · {(item.channels?.length?item.channels:[item.channel]).map(c=>networks[c]).join(" / ")} · {formats[item.format]}</p>
  </>
}

/** Preserve the dated recommendation after upgrade, even before a channel is connected. */
export function StudyBriefing({study,paid=false}:{study:FreeStudy;paid?:boolean}){
  const r=study.result
  if(!r)return null
  if(r.engine==="diagnosis")return <section className="ub-brief">
    <div className="ub-lead">
      <span>{study.name} · ბრენდის კვლევა</span>
      <h2>{r.presentation.title}</h2>
      <p>{r.presentation.lead}</p>
      <div className="ub-links">
        <Link href={paid?"/research?view=initial":"/research"} prefetch={false}>კვლევის ნახვა →</Link>
        {paid&&<Link href="/cabinet?tab=brand#research">კვლევის გაგრძელება →</Link>}
      </div>
    </div>
  </section>
  const short=r.short
  const buyer=short?{question:short.buyers[0]!.question,firstTest:short.buyers[0]!.answer}:r.research?.buyers[0]
  const idea=r.week.items[0]
  return <section className="ub-brief">
    <div className="ub-lead">
      <span>{study.name} · {buyer?"მყიდველის სავარაუდო კითხვა":"პირველი რეკომენდაცია"}</span>
      <h2>{buyer?.question||r.week.focus}</h2>
      <p>{buyer?.firstTest||r.strengths[0]||r.summary}</p>
      <div className="ub-links">
        <Link href={paid?"/research?view=initial":"/research"} prefetch={false}>სრული კვლევა →</Link>
        <Link href="/cabinet?tab=brand">ბრენდი →</Link>
      </div>
    </div>
    <div className="ub-pair">
      <section>
        <span>სტრატეგიის მიზანი</span>
        <h3>{r.plan.objective}</h3>
        <Link href="/cabinet?tab=strategy">სტრატეგია →</Link>
      </section>
      {short?<section>
        <span>პოსტის ნიმუში · {networks[short.post.channel]}</span>
        <h3>{short.post.title}</h3>
        <Link href={paid?"/research?view=initial#post":"/research#post"} prefetch={false}>პოსტის ნახვა →</Link>
      </section>:<section>
        <span>პირველი კვირა · {dates(r.start)}</span>
        {idea?<Idea item={idea}/>:<h3>{r.week.focus}</h3>}
        <Link href="/cabinet?tab=week">{paid?"მიმდინარე კვირის გეგმა":"კვირის გეგმა"} →</Link>
      </section>}
    </div>
  </section>
}

export type BrandContext = {
  brand:string
  brandName:string
  notes:string
  website:string
  study:FreeStudy|null
  week:string
}

type PaidProps=BrandContext & {today:string; data:BriefingData|null}

export function PaidBriefing(props:PaidProps){
  const {data}=props
  return <>
    {data?.due&&<div className="ub-blocked" role="status">
      <strong>{networks[data.due]} · მომდევნო 24 საათში პოსტის გამოქვეყნებაა დაგეგმილი.</strong>
      <p>გამოსაქვეყნებლად ამ ანგარიშთან კავშირი და ნებართვაა საჭირო.</p>
      <Link href="/cabinet?tab=connections">კავშირის შემოწმება →</Link>
    </div>}
    <Work {...props}/>
  </>
}

function Work({brand,brandName,notes,website,study,week,today,data}:PaidProps){
  const saved=study?.brandId===brand&&study.status==="ready"&&study.result?study:null
  const original=saved?.result?.engine==="diagnosis"?null:saved?.result
  const drafts=data?.drafts??[]
  const placements=Array.isArray(data?.items)?data.items:original?.start===week&&data?.focus?original.week.items:[]
  const next=placements.filter(item=>item.date>=today).sort((a,b)=>a.date.localeCompare(b.date))[0]
  const idea=next??placements[0]
  const work=!!(drafts.length||data?.note||idea||data?.focus)
  const objective=data?.objective
  if(saved&&!work&&(!objective||objective===original?.plan.objective))return <StudyBriefing study={saved} paid/>
  const profile=data?.summary||notes||website
  const focus=data?.focus||objective
  const label=drafts.length?(data?.approved?"დამტკიცებულია":"განსახილველია")+" · "+drafts.length+" პოსტი":
    data?.focus?"კვირის ამოცანა":data?.note?"შენი ჩანაწერი პოსტებისთვის":objective?"სტრატეგიის მიზანი":"ბრენდის პროფილი"
  const headline=drafts[0]||data?.focus||data?.note||objective||profile||brandName
  const detail=drafts.length?focus:data?.focus?objective:data?.note?focus:profile
  return <section className="ub-brief">
    <div className="ub-lead">
      <span>{label}{work&&" · "+dates(week)}</span>
      <h2>{headline}</h2>
      {detail&&detail!==headline&&<p>{detail}</p>}
      <div className="ub-links">
        {(drafts.length>0||data?.note)&&<Link href="/cabinet?tab=content">პოსტების ნახვა →</Link>}
        {(!idea||!work)&&<Link href="/cabinet?tab=week">კვირის გეგმა →</Link>}
        {!work&&!objective&&<Link href="/cabinet?tab=brand">ბრენდის ნახვა →</Link>}
        {!saved&&<Link href="/cabinet?tab=strategy">სტრატეგია →</Link>}
      </div>
    </div>
    {(idea||original)&&<div className="ub-pair">
      {idea&&<section>
        <span>{next?"უახლოესი თემა გეგმაში":"კვირის თემა"}</span>
        <Idea item={idea}/>
        <Link href="/cabinet?tab=week">კვირის გეგმა →</Link>
      </section>}
      {original&&<section>
        <span>პირველი კვლევა · {saved?.name}</span>
        <h3>{original.short?.buyers[0]?.question||original.research?.buyers[0]?.question||original.week.focus}</h3>
        <div className="ub-links">
          <Link href="/research?view=initial" prefetch={false}>სრული კვლევა →</Link>
          <Link href="/cabinet?tab=strategy">სტრატეგია →</Link>
        </div>
      </section>}
    </div>}
  </section>
}
