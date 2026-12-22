import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import type { Discussion } from "./discussion"
import { shift, sum, utcDate, windowData, type Amount, type Channel, type Point, type Report } from "../../application/analytics/brand-overview"
import { findings, type Evidence } from "./portrait"

export const priorities = {
  awareness: "ბრენდის გაცნობა",
  dialogue: "აუდიტორიასთან ურთიერთობა",
  demand: "მომხმარებლის დაინტერესება"
}
export type Priority = keyof typeof priorities
export type Signal = "views" | "engagement"
export const measures = { views:"ნახვები", engagement:"ჩართულობა", posts:"პოსტები" }
export const networks = SOCIAL_CHANNEL_NAMES
export type Week = Pick<Point,"date"|"views"|"posts"|"engagement">
export type Frame = {
  weeks: Week[]
  channels: Channel[]
  byChannel: {channel:Channel;weeks:Week[]}[]
  status: Report["status"] | "disconnected"
}
export type Plan = {
  priority:Priority
  brief:string
  objective:string
  rationale:string
  signal:Signal
  topic:string
  path:string[]
  roles:{channel:Channel; reason:string}[]
  format:"series"|"single"
  threshold:Amount
}
export type Assessment = {
  state: "continue"|"watch"|"change"|"baseline"
  title:string
  why:string
  next:string
  check:string
  threshold:Amount
}
export type Entry = {
  id:string
  date:string
  kind:"approved"|"proposal"|"review"|"kept"
  plan:Plan
  reason:string
  frame:Frame
  assessment:Assessment|null
}
export type PriorRecord = { date:string; label:string; body:string }
export type StrategyScreen = {
  discussion?:Discussion
  version:string
  current:Entry|null
  draft:Plan|null
  frame:Frame
  archive:Entry[]
  previous:PriorRecord[]
  warning:string
}

export const fmt=(n:number)=>new Intl.NumberFormat("ka-GE",{maximumFractionDigits:2}).format(n)
export const shortDate=(s:string)=>Number(s.slice(8,10))+" "+["იან","თებ","მარ","აპრ","მაი","ივნ","ივლ","აგვ","სექ","ოქტ","ნოე","დეკ"][Number(s.slice(5,7))-1]
export function lastSunday(now:Date) {
  return shift(utcDate(now.getTime()),-(now.getUTCDay()||7))
}
export function weekly(report:Report, end:string):Week[] {
  const series=report.status==="ready"?report.series:[]
  return Array.from({length:8},(_,i)=>{
    const date=shift(end,(i-7)*7)
    const {posts,views,engagement}=windowData(series,shift(date,-6),date).total
    return {date,posts,views,engagement}
  })
}
function medianLimit(values:Amount[]):Amount {
  if(values.length!==4||values.some(n=>n===null))return null
  const sorted=[...values] as number[]
  sorted.sort((a,b)=>a-b)
  const median=(sorted[1]!+sorted[2]!)/2
  return median===0?null:Math.ceil(median*.75)
}
export function comparison(weeks:Week[],key:keyof typeof measures) {
  const recent=sum(weeks.slice(4).map(w=>w[key])),prior=sum(weeks.slice(0,4).map(w=>w[key]))
  if(weeks.length!==8||recent===null||prior===null)return "ორი ოთხკვირიანი პერიოდის შესადარებლად სრული მონაცემები გვჭირდება."
  return "ბოლო ოთხი კვირის საშუალო — "+fmt(recent/4)+", წინა ოთხის — "+fmt(prior/4)+"."
}
export function historyFact({weeks}:Frame){
  const last=weeks.slice(-4)
  const views=sum(last.map(w=>w.views)),posts=sum(last.map(w=>w.posts)),actions=sum(last.map(w=>w.engagement))
  const numbers=[posts===null?"":fmt(posts)+" პოსტი",views===null?"":fmt(views)+" ნახვა",actions===null?"":fmt(actions)+" ჩართულობა"].filter(Boolean)
  if(!numbers.length)return "ბოლო ოთხი კვირის სრული სურათი ჯერ არ გვაქვს."
  return "ბოლო ოთხი კვირის ჯამი — "+numbers.join(", ")+"."
}
export function propose(name:string,e:Evidence,frame:Frame,priority?:Priority,brief="",format?:Plan["format"]):Plan{
  const recent=frame.weeks.slice(-4)
  const views=sum(recent.map(w=>w.views)),posts=sum(recent.map(w=>w.posts))
  const engaged=sum(recent.map(w=>w.engagement))
  const choice=priority??(views!==null&&views>0&&engaged!==null?"dialogue":"awareness")
  const signal=choice==="awareness"?"views":"engagement"
  const idea=findings(name,e).find(f=>f.key==="topic")
  const topic=idea&&idea.state!=="open"?idea.title:""
  const existing=posts===0&&views!==null&&views>0
  const route=format??(existing||choice==="dialogue"?"series":"single")
  const rationale=existing?"ახალი პოსტის გარეშეც დაფიქსირდა ნახვები. ღირს შევამოწმოთ, რა ინარჩუნებს ინტერესს ძველი მასალიდან.":
    choice==="demand"?"კონკრეტული მაგალითი ადამიანს ეხმარება გადაწყვიტოს, გამოადგება თუ არა შეთავაზება. ჩართულობა ინტერესის ერთ-ერთი ნიშანია. გაყიდვების შესაფასებლად ცალკე მონაცემები დაგვჭირდება.":
    choice==="dialogue"?(views&&engaged===0?"ნახვებს აუდიტორიის მოქმედება არ მოჰყოლია. შევამოწმოთ, დაეხმარება თუ არა მკითხველს კონკრეტული შეკითხვა საუბრის დაწყებაში.":
    "შევამოწმოთ, გაუჩნდება თუ არა მკითხველს საკუთარი გამოცდილების გაზიარების სურვილი, როცა კონკრეტულ საკითხს შევთავაზებთ."):
    views===0?"ნახვები არ დაფიქსირებულა. ჯერ შევამოწმებთ, აღწევს თუ არა მასალა აუდიტორიამდე.":
    "პირველი ამოცანაა, ადამიანს ერთი პოსტიდანვე შეეძლოს გაიგოს, რას სთავაზობს ბრენდი. ნახვებით მასალის გავრცელებას დავაკვირდებით."
  const first=topic?(idea?.state==="confirmed"?"შენი შერჩეული თემა — ":"ვებსაიტიდან შერჩეული თემა — ")+topic+".":
    "ვუპასუხოთ კითხვას, რაში შეიძლება დამეხმაროს „"+name+"“."
  const approach=route==="series"?"თემა რამდენიმე ნაწილად გავშალოთ. ყოველი პოსტი ერთ კითხვას უპასუხებს და შემდეგს წამოჭრის.":
    "ერთი დასრულებული ამბავი ერთ პოსტში მოვყვეთ. მთავარი აზრი პირველივე წინადადებაში გამოვკვეთოთ."
  const end=choice==="dialogue"?"მკითხველებს ვთხოვოთ საკუთარი მაგალითი. შემდეგ პოსტში მათ მიერ დასმულ კითხვას ვუპასუხოთ.":
    choice==="demand"?"ვაჩვენოთ კონკრეტული გამოყენების მაგალითი და დავუტოვოთ დაინტერესებულ ადამიანს შეკითხვის დასმის მარტივი გზა.":
    "დავაკვირდეთ, რა ფორმით აღწევს ერთი და იგივე თემა აუდიტორიამდე უფრო ხშირად. განვმარტოთ, სად შეიძლება მეტი ინფორმაციის მიღება."
  return {priority:choice,brief,objective:{
    dialogue:"ბრენდის გარშემო მეტი ადამიანი ჩავრთოთ საუბარში.",
    awareness:"გავზარდოთ ბრენდის მასალების ხილვადობა სოციალურ ქსელებში.",
    demand:"დავეხმაროთ დაინტერესებულ ადამიანებს შეთავაზების შეფასებასა და შეკითხვის დასმაში."
  }[choice],rationale,signal,topic,path:[first,approach,end],format:route,
    threshold:medianLimit(recent.map(w=>w[signal])),
    roles:frame.channels.map(channel=>({channel,reason:channel==="linkedin"?
      "გავარჩიოთ პროფესიული ამოცანა და ვაჩვენოთ, რას ცვლის ჩვენი გადაწყვეტილება კონკრეტულ სამუშაო სიტუაციაში.":channel==="facebook"?
      choice==="dialogue"?"ერთი მსჯელობა და კონკრეტული კითხვა კომენტარებში საუბრის გასაგრძელებლად.":"მოკლე ამბავი და მასთან დაკავშირებული მაგალითი, რომ მთავარი სათქმელი ცალკე პოსტშიც გასაგები იყოს.":
      "ფოტოების სერიით ან მოკლე ვიდეოთი თვალსაჩინოდ ვაჩვენოთ მთავარი იდეა და შედეგი."}))}
}

export function rule(threshold:Amount) {
  const baseline=threshold===null?"ოთხი სრული კვირის მონაცემებით დავადგენთ ზღვარს. თუ მედიანა ნულია, რიცხვით ზღვარს არ დავაწესებთ.":
    "გადახედვის ზღვარი კვირაში — "+fmt(threshold)+"."
  return baseline+" ზღვარი ოთხი კვირის მედიანის 75%-ია, დამრგვალებული ზემოთ. ზედიზედ სამი სრული კვირა ზღვარს ქვემოთ სტრატეგიის გადახედვის საფუძველია. სამივე კვირას პოსტებიც უნდა გამოქვეყნდეს. თუ სამივე კვირის შედეგი ნულია, მიმართულებას რიცხვითი ზღვრის გარეშეც გადავხედავთ. ცვლილებას შენი თანხმობა სჭირდება."
}

// Only full UTC weeks AFTER approval count toward a change. Historical data may
// establish a benchmark but cannot be turned into decisions made at the time.
export function assess(plan:Plan,frame:Frame,approved:string,priorLimit:Amount=null):Assessment|null{
  const {weeks}=frame,signal=plan.signal
  const last=weeks.at(-1)
  if(!last||shift(last.date,-6)<=approved||last[signal]===null||frame.status!=="ready")return null
  const current=last[signal],previous=weeks.at(-2)?.[signal]??null
  const eligible=weeks.filter(w=>shift(w.date,-6)>approved)
  const threshold=priorLimit??plan.threshold??medianLimit(eligible.slice(-4).map(w=>w[signal]))
  const review=shortDate(shift(last.date,8))
  const title=measures[signal]+" · "+fmt(current)+(previous===null?"":previous===current?" · უცვლელი":
    previous===0?" · წინა კვირა — 0":" · "+(current>previous?"ზრდა ":"კლება ")+fmt(Math.abs(current-previous)*100/previous)+"%")
  const summary=comparison(weeks,signal)
  const base={threshold,title,check:"შემდეგი შეფასება · "+review+". ახალი კვირის მონაცემებს იმავე პირობით გადავამოწმებთ."}
  const count=(below:(w:Week)=>boolean)=>{
    let n=0
    for(const w of [...eligible].reverse()){if(!below(w))break;n++}
    return n
  }
  const streak=threshold===null||(!plan.threshold&&!priorLimit)?0:count(w=>w[signal]!==null&&w[signal]!<threshold)
  const inactive=count(w=>w[signal]===0&&w.posts!==null&&w.posts>0)
  if(threshold===null&&inactive<3)return {...base,state:"baseline",why:summary+" რიცხვითი ზღვრის განსაზღვრისთვის საკმარისი მონაცემები ჯერ არ გვაქვს. ამ კვირის შედეგს შედარებისთვის ვინახავთ.",
    next:last.posts===0?"შევამოწმოთ გამოქვეყნების გეგმა.":"დავაკვირდეთ, რა შედეგს მოიტანს შემდეგი მასალა."}
  if(streak>=3||inactive>=3){
    const tested=eligible.slice(-3).every(w=>w.posts!==null&&w.posts>0)
    if(!tested)return {...base,state:"watch",why:summary+" ბოლო სამივე კვირაში ახალი პოსტის გამოქვეყნებას ვერ ვადასტურებთ. მიდგომის ეფექტიანობაზე დასკვნა ნაადრევია.",
      next:"გადავამოწმოთ გამოქვეყნების თარიღები და კავშირების სტატუსი."}
    return {...base,state:"change",why:summary+(inactive>=3?" ზედიზედ სამი კვირაა, პოსტების მიუხედავად მაჩვენებელი ნულია.":" ზედიზედ სამი კვირაა, პოსტების მიუხედავად მაჩვენებელი შეთანხმებულ ზღვარზე დაბალია.")+" მიზეზი ჯერ დაუდგენელია.",
      next:plan.format==="series"?"ვცადოთ დამოუკიდებელი პოსტები, რომელთა გაგებაც წინა ნაწილის წაკითხვას არ მოითხოვს.":"ერთი თემის გარშემო ოთხკვირიანი სერია მოვამზადოთ, რომ მკითხველს დაბრუნების მიზეზი ჰქონდეს.",
      check:"ჯერ შევამოწმოთ მონაცემების სიზუსტე. დამტკიცების შემთხვევაში მომდევნო ოთხი სრული კვირის საშუალოს წინა ოთხს შევადარებთ."}
  }
  if(threshold!==null&&!plan.threshold&&!priorLimit)return {...base,state:"baseline",why:summary+" პირველი ოთხი სრული კვირის მიხედვით გადახედვის ზღვარი განვსაზღვრეთ — "+fmt(threshold)+".",
    next:"ამ მაჩვენებელს მომდევნო სრული კვირიდან გამოვიყენებთ."}
  if(streak===2)return {...base,state:"watch",why:summary+" ზედიზედ ორი კვირაა, მაჩვენებელი ზღვარზე დაბალია. ცვლილებას მესამე სრული კვირის შემდეგ განვიხილავთ.",
    next:"გადავამოწმოთ გამოქვეყნების სიხშირე და მონაცემების სისრულე."}
  const spike=previous!==null&&previous>0&&current>=previous*2
  return {...base,state:"continue",why:summary+(streak===1?
    " ამჯერად შედეგი ზღვარს ჩამოსცდა. მიმართულების გადასახედად ზედიზედ სამი ასეთი კვირაა საჭირო.":
    spike?" ერთკვირიანი ზრდა ჯერ არ გვიჩვენებს, განმეორდება თუ არა წარმატება.":" შეთანხმებული პირობა სტრატეგიის გადასახედად არ შესრულებულა."),
    next:spike?"იგივე ფორმატი სხვა თემაზეც ვცადოთ და შედეგები შევადაროთ.":streak?"მთავარი თემა შევინარჩუნოთ და პოსტის დასაწყისის სხვა ვარიანტი გამოვცადოთ.":plan.path[1]!}
}
