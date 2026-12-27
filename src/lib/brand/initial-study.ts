import { currentWeek } from "../../application/dashboard/model"
import { days, shift, type Channel } from "../../application/analytics/brand-overview"
import { findings, type Evidence, type Finding } from "./portrait"
import { lastSunday, propose, weekly, type Frame, type Plan, type StrategyScreen } from "./strategy"
import { localDate, recommend, type Outline, type Placement } from "./week"
import type { BuyerDecision, PriceRecord } from "../../blueprints/social/brand-discovery/commercial"
import type { SocialStrategyProposal } from "../../blueprints/social/strategy/model"
import type { PostConsideration } from "../../blueprints/social/weekly-planning/posts"
import type { ShortReport } from "../../blueprints/social/study/model"
import type { Snapshot } from "../preview/website"

export type StudyInput = { name:string; website:string; notes:string; voice?:string; topic?:string; ownerComparisons?:string }
export type StudyBuyer = Omit<BuyerDecision,"offerKeys"|"priceIds"> & {
  offers:string[]
  prices:Pick<PriceRecord,"name"|"sku"|"kind"|"amount"|"currency"|"capturedAt">[]
}
export type StudyPlacement = Placement & {
  channels?:Channel[]
  consideration?:PostConsideration
  checks?:{deadline:string;action:string}[]
  fallback?:string
}
export type StudyResult = {
  // Older saved reports retain their original shape.
  engine?:"f1"|"short"
  /** The short study. It has a finished post instead of a first-week plan. */
  short?:ShortReport
  research?:{
    positioning:string
    buyers:StudyBuyer[]
    priceReview?:{source:string;capturedAt:string;prices:{name:string;amount:string;currency:string}[]}
    pages:string[]
    horizon:string
    channels:Omit<SocialStrategyProposal["channels"][number],"languageEvidence">[]
    measurement:SocialStrategyProposal["measurement"]
    audience?:string
    progress:string[]
    schedule:string
  }
  summary:string
  evidence:Evidence
  findings:Omit<Finding,"sample">[]
  strengths:string[]
  gaps:string[]
  plan:Plan
  week:Omit<Outline,"items"> & {items:StudyPlacement[]}
  start:string
}

export function initialFrame(now:Date):Frame {
  return {status:"disconnected",weeks:weekly({status:"pending"}, lastSunday(now)),channels:[],byChannel:[]}
}

function fragment(s:string,limit=100){
  const sentence=s.replace(/\s+/g," ").trim().split(/[.!?](?:\s+|$)/u)[0]||""
  return sentence.length<=limit?sentence:sentence.slice(0,limit-1).replace(/\s+\S*$/u,"")+"…"
}

// Keep measured channels empty until the owner connects an account.
export function studyEvidence({website,topic,voice}:StudyInput,site:Snapshot|null,now:Date):Evidence{
  const host=website?new URL(website).hostname.replace(/^www\./,""):""
  const observed=now.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})
  return {
    host,site,observed:site?observed:"",saved:false,accounts:[],history:[],
    status:site?"ready":website?"unavailable":"absent",
    answers:{topic:topic?{value:topic,version:"initial"}:null,voice:voice?{value:voice,version:"initial"}:null}
  }
}

export function initialStudy(input:StudyInput,site:Snapshot|null,now:Date):StudyResult{
  const {name,notes,topic,website}=input
  const evidence=studyEvidence(input,site,now)
  const conclusions=findings(name,evidence).map(({name,key,short,title,links,state,why})=>({name,key,short,title,links,state,why}))
  const offer=fragment(notes||site?.description||site?.topics[0]||"")
  const summary=offer?(notes?"შენი აღწერიდან":"საიტის მთავარი გვერდიდან")+" ჩანს, რას სთავაზობს „"+name+"“ აუდიტორიას — „"+offer+"“.":"პირველ ეტაპზე „"+name+"“-ის შეთავაზება ერთი კონკრეტული მაგალითით გავაცნოთ აუდიტორიას."
  const strengths:string[]=[],gaps:string[]=[]
  if(topic)strengths.push("უკვე ვიცით, რა შეკითხვას უნდა ვუპასუხოთ პირველ კვირაში — „"+fragment(topic)+"“. პასუხი კონკრეტული მაგალითით შეგვიძლია ვაჩვენოთ.")
  else if(notes)strengths.push("შენი აღწერიდან შეგვიძლია ავარჩიოთ პირველი ამბის თემა და მკითხველს ვაჩვენოთ, როდის გამოადგება შეთავაზება.")
  if(site){
    if(site.topics.length>0)strengths.push("მთავარ გვერდზე ცალკე ჩანს "+site.topics.slice(0,2).map(x=>"„"+x+"“").join(" და ")+". ამ საკითხებიდან შეგვიძლია პირველი თემის შერჩევა.")
    else if(site.description)strengths.push("ვებსაიტზე მოცემულია მოკლე აღწერა — „"+fragment(site.description)+"“.")
    if(site.contact)strengths.push("მთავარ გვერდზე ვიპოვეთ ტელეფონის ან ელფოსტის პირდაპირი ბმული. დაინტერესებულ ადამიანს შეუძლია მაშინვე დაგიკავშირდეს.")
    else gaps.push("მთავარ გვერდზე ტელეფონის ან ელფოსტის პირდაპირი ბმული ვერ ვიპოვეთ. დავაზუსტოთ, რომელი გზით შეიძლება შეკითხვის დასმა.")
  }else gaps.push(website?"საიტის შინაარსის გადამოწმება ვერ მოხერხდა. შეფასება შენს აღწერას ეყრდნობა.":"ამ ეტაპზე მხოლოდ შენი აღწერა გვაქვს. ჯერ ვერ ვადარებთ, როგორ წარადგენს ბრენდი თავს სხვა არხებში.")
  if(!topic)gaps.push("ტიპური მომხმარებლის მთავარი შეკითხვა დასაზუსტებელია. პირველი კვირის თემას სამუშაო ვარაუდად მივიჩნევთ.")
  gaps.push("ჯერ არ გვაქვს სოციალური ქსელების სტატისტიკა. არხებს და გამოქვეყნების დღეებს პირველი ცდისთვის ვარჩევთ.")
  const frame=initialFrame(now)
  const options:Frame={...frame,channels:["facebook","instagram"]}
  // Compare alternatives only when the supplied evidence gives a second angle.
  const distinct=(site?.topics??[]).filter(s=>s.trim().length>3&&!/^(მთავარი|ჩვენ შესახებ|კონტაქტი|home|menu|contact|about us|cookie|კალათა|შესვლა)$/iu.test(s.trim()))
  const series=distinct.length>=2||!!(topic&&notes)
  const priority=site?.contact&&!!(topic||offer)?"demand":"awareness"
  const plan=propose(name,evidence,options,priority,fragment(notes,300),series?"series":"single")
  if(!plan.topic&&offer){
    plan.topic="„"+offer+"“"
    plan.path[0]=(notes?"შენი აღწერიდან":"საიტის აღწერიდან")+" ავირჩიეთ თემა — "+plan.topic+"."
  }
  const core=plan.topic||"„"+name+"“"
  plan.rationale=(priority==="demand"?
    "საიტზე პირდაპირი საკონტაქტო ბმული ჩანს. თემით "+core+" ვაჩვენოთ, რა შემთხვევაში ღირს დაკავშირება. ":
    "თემით "+core+" დავიწყოთ, რათა ახალმა მკითხველმა „"+name+"“ კონკრეტულ შეთავაზებას დაუკავშიროს. ")+plan.rationale
  const today=localDate(now),monday=currentWeek(now)
  const start=today===monday?monday:shift(monday,7)
  const screen:StrategyScreen={current:null,draft:plan,frame:options,archive:[],previous:[],version:"",warning:""}
  const week=recommend(screen,start,today,name)
  week.basis=series?
    "არჩეულ თემას ორი მხრიდან ვაჩვენებთ. პირველ პუბლიკაციაში წამოჭრილ საკითხს მეორე გააღრმავებს.":
    "ჯერ ერთ მკაფიო საკითხს გამოვცდით. გამოხმაურების შეფასებამდე თემის გამეორებას არ ვგეგმავთ."
  week.items=week.items.map((item,i)=>{
    const other=distinct.find(t=>!core.includes(t))
    const title=i===1&&other?"„"+fragment(other,80)+"“ · "+item.title:item.title
    const audience=priority==="demand"?
      (i===0?"მივმართავთ მათ, ვისაც ეს საჭიროება აქვს და გამოსავალს ეძებს.":"მივმართავთ მათ, ვინც უკვე რამდენიმე ვარიანტს ადარებს."):
      (i===0?"მივმართავთ მათ, ვინც „"+name+"“-ს პირველად ეცნობა.":"მივმართავთ მათ, ვისაც შეთავაზება უკვე აინტერესებს და მისი გამოყენების ნახვა სურს.")
    const channel=item.channel==="instagram"?"Instagram-ის კარუსელში საკითხს ეტაპებად ვაჩვენებთ.":"Facebook-ზე ახსნა და მკითხველის შეკითხვები ერთ სივრცეში დარჩება."
    return {...item,title,why:audience+" "+item.why+" "+channel}
  })
  plan.roles=plan.roles.filter(role=>week.items.some(item=>item.channel===role.channel))
  return {summary,evidence,findings:conclusions,strengths,gaps,plan,week,start}
}

// Transfer the same editorial decisions into the first paid calendar exactly
// once, keeping the immutable report and adapting old dates if necessary.
export function carryWeek(result:StudyResult,start:string,today:string,channels:Channel[],strategy:string|null,saved?:Outline):Outline {
  const first=start<today?today:start
  const last=shift(start,6)
  if(result.engine==="f1"&&result.start===start){
    const deferred=[...result.week.deferred]
    const items=result.week.items.flatMap(item=>{
      // The F1 dates already account for the day planning began. Refresh
      // keeps past placements from the saved version and must not add them again.
      const date=item.date<first?first:item.date
      const selected=[...new Set(item.channels?.length?item.channels:[item.channel])]
      const connected=selected.filter(channel=>!channels.length||channels.includes(channel))
      if(!connected.length)deferred.push(item.title+" · დაგეგმილი არხი დასაკავშირებელია.")
      // The report groups one idea across channels. The cabinet edits a
      // placement per destination, without inventing a substitute channel.
      return connected.filter(channel=>item.date>=first||!saved?.items.some(p=>
        p.date<first&&p.channel===channel&&p.title===item.title
      )).map(channel=>({...item,date,channel,channels:[channel]}))
    })
    return {...result.week,strategy,items,deferred}
  }
  const items=result.week.items.map(item=>{
    const date=shift(first,Math.max(0,days(result.start,item.date)-1))
    const channel=channels.includes(item.channel)?item.channel:channels[0]??item.channel
    return {...item,date:date>last?last:date,channel,...(channel!==item.channel?{
      format:channel==="instagram"?"carousel" as const:"image" as const,
      why:"თემა პირველი კვირის გეგმიდან გადმოვიტანეთ და შენ მიერ დაკავშირებულ არხს მოვარგეთ."
    }:{})}
  })
  return {...result.week,strategy,items}
}
