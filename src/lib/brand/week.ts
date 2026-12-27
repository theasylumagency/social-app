import {parseDiscussion,type Discussion,type Discuss} from "./discussion"
import {days,shift,type Channel} from "../../application/analytics/brand-overview"
import {currentWeek,isWeek} from "../../application/dashboard/model"
import {type Plan,type Week,type StrategyScreen,networks,measures,fmt,shortDate} from "./strategy"

export const stages={
  awareness:["პირველი გაცნობა","თემის გაღრმავება","ინტერესის შენარჩუნება"],
  dialogue:["საუბრის დაწყება","პასუხების მოსმენა","დიალოგის გაგრძელება"],
  demand:["საჭიროების ამოცნობა","შეთავაზების შეფასება","შემდეგი ნაბიჯი"]
}
export const formats={text:"ტექსტი",image:"ფოტო და ტექსტი",carousel:"კარუსელი",story:"სთორი",reel:"რილსი",video:"ვიდეო",video_story:"ვიდეოსთორი"}
export function supportsFormat(channel:Channel,format:string) {
  if(format==="video_story")return channel==="instagram"
  if(channel==="linkedin")return ["text","image","carousel","video"].includes(format)
  return channel!=="instagram"||format!=="text"
}
type Format=keyof typeof formats

/** Project saved production formats into public placements without changing job or credit keys. */
export function formatLabel(format:Format,channels:readonly Channel[],labels=formats) {
  if(format!=="video" || !channels.some(c=>c==="facebook" || c==="instagram"))return labels[format]
  return channels.includes("linkedin") ? labels.reel+" / "+labels.video+" (LinkedIn)" : labels.reel
}

/** One choice per placement. Retain the exact stored key when editing an existing plan. */
export function formatOptions(channel:Channel,current:Format) {
  const duplicate=channel==="linkedin"||current==="video" ? "reel" : "video"
  return (Object.keys(formats) as Format[])
    .filter(key=>key!==duplicate && supportsFormat(channel,key))
    .map(key=>({key,label:formatLabel(key,[channel])}))
}

export type Placement={videoSource?:"original"|"illustrative";thread?:string;title:string;channel:Channel;date:string;format:keyof typeof formats;why:string}
export type Outline={
  strategy:string|null;goal:string;priority:Plan["priority"];signal:Plan["signal"];brief:string
  stage:number;focus:string;basis:string;watch:string;items:Placement[];deferred:string[]
  context?:string;comparison?:string;preparation?:string
}
export type Revision={accepted?:boolean;id:string;source:"edited"|"suggested"|"reviewed";reason:string;body:Outline;date:string}
export type WeekScreen={
  editorial?:import("../../blueprints/social/weekly-planning/channel-plan").WeeklyEditorialDecision
  motion?:import("../../application/weekly-video").VideoOverview
  discussion?:Discussion;accepted?:boolean
  start:string;today:string;thisWeek:string;version:string;available:Channel[];plan:Outline|null;proposal:Outline|null
  changes:Revision[];notes:string;conclusion:string;measurement:Week|null;assessment:string
  published?:{title:string;channel:Channel;date:string}[]
  prior:string[];legacy:boolean;otherStrategy:boolean;pendingChange:boolean
}
export function localDate(now:Date){
  return new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tbilisi",year:"numeric",month:"2-digit",day:"2-digit"}).format(now)
}
export function permittedWeek(start:string,now:Date){
  const monday=currentWeek(now)
  return isWeek(start)&&start>=shift(monday,-7*520)&&start<=shift(monday,7)
}
const usable=(s:string)=>s.trim().slice(0,160)
export function recommend(screen:StrategyScreen,start:string,today:string,name:string,previous?:Outline):Outline{
  const {current,draft,frame}=screen
  const plan=current?.plan??draft!
  const {priority,signal,objective:goal,format,brief}=plan
  const topic=usable(plan.topic)||"„"+usable(name)+"“"
  const last=frame.weeks.at(-1)
  const measured=last?.[signal]??null
  const published=last?.posts??null
  const established=measured!==null&&measured>0
  const repeated=established&&frame.weeks.slice(-3).length===3&&frame.weeks.slice(-3).every(w=>(w[signal]??0)>0)
  const stage=repeated?2:established?1:0
  const basis=measured===null?"ბოლო სრული კვირის მაჩვენებელი უცნობია. ვიწყებთ სამუშაო ვარაუდით და შედეგს გამოქვეყნების შემდეგ შევამოწმებთ.":
    repeated?"ბოლო სამივე სრულ კვირაში დაფიქსირდა აქტივობა. ვცდით, შენარჩუნდება თუ არა ინტერესი შემდეგ მასალაზეც.":
    established?"ბოლო სრულ კვირაში აქტივობა დაფიქსირდა. ახლა შევამოწმებთ, რამდენად საინტერესოა კონკრეტული მაგალითი.":
    published===0?"ბოლო სრულ კვირაში პოსტი არ გამოქვეყნებულა. ახალი მიდგომის შესაფასებლად ჯერ მასალა გვჭირდება.":
    signal==="views"?"ბოლო სრულ კვირაში ნახვები არ დაფიქსირდა. შევამოწმოთ, მიაღწევს თუ არა მასალა აუდიტორიამდე.":
      "ბოლო სრულ კვირაში ჩართულობა არ დაფიქსირდა. ვცადოთ შეკითხვა, რომელსაც მკითხველი საკუთარი გამოცდილებით უპასუხებს."
  const context=last?shortDate(shift(last.date,-6))+" – "+shortDate(last.date)+" · "+measures[signal]+" "+(measured===null?"—":fmt(measured))+" · პოსტები "+(published===null?"—":fmt(published))+" · UTC":""
  const focus={
    awareness:["ერთი მაგალითით გავაცნოთ მკითხველს ბრენდის მთავარი სათქმელი.","ვაჩვენოთ მკითხველს, როგორ უკავშირდება თემა მის ყოველდღიურობას.","ნაცნობი თემა ახალი კუთხით გავხსნათ და მკითხველს გაგრძელების მიზეზი მივცეთ."],
    dialogue:["ერთი კონკრეტული კითხვით მკითხველს საუბარში ჩართვა გავუადვილოთ.","გავარკვიოთ, რომელი გამოცდილების გაზიარება სურთ მკითხველებს.","მკითხველების გამოხმაურებას ახალი მაგალითით ვუპასუხოთ."],
    demand:["დავეხმაროთ ადამიანს ამოიცნოს, როდის გამოადგება შეთავაზება.","ერთი შემთხვევით ავხსნათ, ვისთვის არის შეთავაზება გამოსადეგი.","გავამარტივოთ შეკითხვის დასმა გადაწყვეტილების მიღებამდე."]
  }[priority][stage]!
  const watch=priority==="awareness"?"შევადაროთ კვირის ნახვები წინა პერიოდს. ერთ ადამიანს მასალის რამდენჯერმე ნახვა შეუძლია.":
    priority==="dialogue"?"შევადაროთ ჩართულობა წინა კვირას. ცალკე გადავხედოთ კომენტარებს, რომ გავიგოთ, რას პასუხობენ მკითხველები.":
    "ჩართულობას შევადარებთ წინა კვირას. შეთავაზებაზე მიღებული კითხვები ცალკე უნდა აღვრიცხოთ. ჩართულობა გაყიდვას ვერ ადასტურებს."
  // Choose distinct communication jobs before counting placements. The dates
  // are suggestions and do not imply an optimal publishing hour or reach.
  const jobs:{title:string;why:string;visual:boolean;follow:boolean}[]=[]
  const add=(title:string,why:string,visual=false,follow=false)=>jobs.push({title,why,visual,follow})
  const alternate=previous?.strategy===(current?.id??null)&&previous?.stage===stage&&previous.items[0]?.title.includes(topic)&&!previous.items[0]?.title.startsWith("სხვა რაკურსი")
  if(priority==="awareness"){
    add(alternate?"სხვა რაკურსი · "+topic:topic+(stage===0?" · ერთი ამბავი":stage===1?" · კონკრეტული მაგალითი":" · ახალი პერსპექტივა"),
      alternate?"გამოვცადოთ სხვა შესავალი იმავე თემაზე, რათა შევადაროთ მკითხველის ინტერესი.":"ავირჩიოთ ერთი ეპიზოდი, რომელიც წინასწარი ცოდნის გარეშეც გასაგებია. პირველივე წინადადებაში გამოჩნდეს, რატომ ეხება ის მკითხველს.",stage>0)
    if(format==="series"||(measured===0&&published!==null&&published>0))
      add("იგივე თემა ერთი კადრით","ცალკე ვიზუალური მაგალითით ვცდით მათ დაინტერესებასაც, ვინც ვრცელ ტექსტს გამოტოვებს.",true,true)
  }else if(priority==="dialogue"){
    if(format==="series")add(topic+" · საუბრის საგანი","ჯერ გავაცნოთ კონკრეტული სიტუაცია, რომ მკითხველს საკუთარი გამოცდილება გაახსენდეს.",true)
    add((alternate?"რომელ გამოსავალს აირჩევდი? · ":"შენ როგორ მოიქცეოდი? · ")+topic,"ერთი მოკლე კითხვა მკითხველს საშუალებას მისცემს, თავისი გამოცდილება გაგვიზიაროს.",false,format==="series")
    if(repeated)add("მკითხველის თვალით · "+topic,"განვიხილოთ საკითხის კიდევ ერთი მხარე. მკითხველის ციტატა მხოლოდ რეალური პასუხისა და ნებართვის შემთხვევაში გამოვიყენოთ.",true,true)
  }else{
    add(topic+" · ვისთვისაა გამოსადეგი?","ერთი დადასტურებული მაგალითი მკითხველს საკუთარი საჭიროების ამოცნობაში დაეხმარება.",true)
    if(format==="series"||established)add("რა უნდა იცოდე არჩევამდე?","შევადაროთ გადაწყვეტილების ორი კრიტერიუმი და ავხსნათ, სად შეიძლება შეკითხვის დასმა.",false,true)
  }
  const first=start<today?today:start
  const remaining=days(first,shift(start,6))
  const items:Placement[]=[],deferred:string[]=[]
  let slot=0
  for(const job of jobs){
    const channel=job.visual && frame.channels.includes("instagram") ? "instagram"
      : frame.channels.includes("linkedin") && (job.follow || !frame.channels.includes("facebook")) ? "linkedin"
      : frame.channels.find(c=>c!=="instagram") ?? frame.channels[0]
    if(!channel){deferred.push(job.title+" · არხი შესარჩევია");continue}
    if(slot>=remaining){deferred.push(job.title+" · გაგრძელებისთვის დრო აღარ რჩება. განვიხილოთ მომდევნო კვირაში.");continue}
    const timing=job.follow?" ჯერ პირველი გამოხმაურებისთვის დავტოვოთ დრო.":jobs.length===1?" კვირის დასაწყისშივე გავუზიაროთ, რომ რეაქციას დავაკვირდეთ.":" ამით ვიწყებთ, რომ გაგრძელებამდე თემა გასაგები იყოს."
    const why=job.why+(remaining<7&&!job.follow?" დარჩენილ დროში პირველ რიგში ამ საკითხს მივხედოთ.":timing)
    items.push({title:job.title,why,channel,
      date:shift(first,slot),format:job.visual?(channel==="instagram"?"carousel":"image"):channel==="instagram"?"story":"text"})
    slot+=remaining>=jobs.length*2-1?2:1
  }
  const comparison=!previous?"":previous.strategy!==(current?.id??null)?"წინა კვირის შემდეგ სტრატეგია შეიცვალა.":
    "წინა კვირის გეგმაში "+previous.items.length+" პუბლიკაცია იყო. "+(previous.focus===focus?"ამოცანას ვაგრძელებთ. ":"")+
    (items.length===previous.items.length?"ამჯერადაც იმავე სიხშირეს ვცდით.":items.length>previous.items.length?"ამ კვირაში დამატებით ნაბიჯს ვცდით.":"ამ კვირაში ნაკლებ პუბლიკაციას ვგეგმავთ.")
  const preparation=priority==="demand"?"შევამოწმოთ შეთავაზების პირობები და როგორ შეიძლება შეკითხვის დასმა.":
    priority==="dialogue"?"შევარჩიოთ რეალური სიტუაცია და მოვამზადოთ კითხვა. სხვისი პასუხის გაზიარებამდე ნებართვა დაგვჭირდება.":
    "შევარჩიოთ ერთი გადამოწმებული ამბავი თემაზე „"+(usable(plan.topic)||usable(name))+"“."
  return {strategy:current?.id??null,goal,priority,signal,brief,stage,focus,basis,watch,items,deferred,context,comparison,preparation}
}

export type WeekEdit={focus:string;items:Placement[];stage:number}
export type WeekAction=Discuss|{action:"read"}|{action:"edit";version:string;reason:string;edit:WeekEdit}|{action:"review"|"refresh";version:string;reason:string}
const bounded=(x:unknown,n:number):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=n&&!x.includes(String.fromCharCode(0))
export function parseWeek(form:FormData,start:string,now:Date):WeekAction|null{
  if(!permittedWeek(start,now))return null
  const action=form.get("action"),reason=form.get("reason"),version=form.get("version")
  if(action==="weekly.discuss")return parseDiscussion(form,true)
  if(action==="weekly.read")return {action:"read"}
  if(typeof version!=="string"||!/^([0-9a-f]{64})$/.test(version)||!bounded(reason,1200))return null
  if(action==="weekly.review"&&start<currentWeek(now))return {action:"review",version,reason}
  if(start<currentWeek(now))return null
  if(action==="weekly.refresh")return {action:"refresh",version,reason}
  const body=form.get("edit")
  if(action!=="weekly.edit"||typeof body!=="string")return null
  try{
    const {focus,items,stage}=JSON.parse(body)
    if(!bounded(focus,500)||!Array.isArray(items)||![0,1,2].includes(stage))return null
    const dates=new Set(Array.from({length:7},(_,i)=>shift(start,i)))
    const placements:Placement[]=[]
    for(const item of items){
      const {title,why,date,channel,format}=item
      if(!bounded(title,240)||!bounded(why,600)||!Object.hasOwn(networks,channel)||!Object.hasOwn(formats,format)||
        typeof channel!=="string"||typeof format!=="string"||!supportsFormat(channel as Channel,format)||typeof date!=="string"||
        !dates.has(date))return null
      if(item.videoSource!==undefined&&item.videoSource!=="original"&&item.videoSource!=="illustrative")return null
      placements.push({...(item.videoSource?{videoSource:item.videoSource}:{}),title:title.trim(),why:why.trim(),date,channel:channel as Channel,format:format as Placement["format"]})
    }
    return {action:"edit",version,reason,edit:{focus:focus.trim(),stage,items:placements.sort((a,b)=>a.date.localeCompare(b.date))}}
  }catch{return null}
}
