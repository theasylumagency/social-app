import {shift} from "../../application/analytics/brand-overview"
import {displayDate} from "../../application/dashboard/model"
import {formatLabel,type Outline,type Placement} from "./week"
import {historyFact,measures,networks,priorities,rule,type Frame,type Plan,type Priority} from "./strategy"
import type {ConversationEntry} from "./discussion"

export type WeekContext={kind:"week";plan:Outline;start:string;today:string;item:number|null;editable:boolean;canAccept:boolean}
export type Context=WeekContext|{kind:"strategy";plan:Plan;frame:Frame;review:string}
type Change={kind:"focusWeek";text:string}|{kind:"title";index:number;text:string}|{kind:"move";indexes:number[];date:string}|{kind:"omit";indexes:number[]}|
  {kind:"format";indexes:number[];format:Placement["format"]}|
  {kind:"strategy";priority:Priority;format:Plan["format"];preview?:boolean}|{kind:"acceptWeek"}
export type Choice={label:string;do:Change|{kind:"keep"}|{kind:"focus";value:"tone"|"topic"|"goal"|"timing"}}
export type Followup="tone"|"topic"|"audience"
export type Answer={followup?:Followup;outcome:ConversationEntry["outcome"];reply:string;choices:Choice[];change?:Change}
const answer=(reply:string):Answer=>({outcome:"answered",reply,choices:[]})
const clarify=(reply:string,choices:Choice[]=[]):Answer=>({outcome:"clarify",reply,choices})
const ask=(followup:Followup,reply:string):Answer=>({...clarify(reply),followup})
const keep:Choice={label:"უცვლელად დავტოვოთ",do:{kind:"keep"}}
const suggest=(reply:string,change:Change,label:string):Answer=>({outcome:"proposed",reply,choices:[{label,do:change},keep]})
const weekdays=["ორშაბათ","სამშაბათ","ოთხშაბათ","ხუთშაბათ","პარასკევ","შაბათ","კვირ"]
const labels=["ორშაბათს","სამშაბათს","ოთხშაბათს","ხუთშაბათს","პარასკევს","შაბათს","კვირას"]
const normalize=(s:string)=>s.toLowerCase().replace(/[.,!?„“”"…:;()\-–—]+/gu," ").trim().replace(/\s+/gu," ")
const dayIndex=(word:string)=>weekdays.findIndex((root,i)=>i===6?/^კვირ(ა|ას|ისთვის|ისკენ)$/.test(word):
  word===root||["ს","ი","ის","ისთვის","ზე","სკენ","ამდე"].some(s=>word===root+s))
const exactMove=(s:string)=>{
  // Only a narrowly phrased, affirmative request can skip the preview.
  // In particular, punctuation, negation, quoting and multiple clauses fail closed.
  if(/[?？„“”"«»\n;:]/u.test(s))return false
  const parts=normalize(s).split(" ").filter(w=>!["გთხოვ","გთხოვთ","ეს","პოსტი","პუბლიკაცია"].includes(w))
  return parts.length===2&&parts.some(w=>dayIndex(w)>=0)&&parts.some(w=>/^(გადავიტანოთ|გადაიტანე|გადაიტანეთ|გადამიტანე|გადამიტანეთ)$/.test(w))
}
function pick(ctx:WeekContext){
  return ctx.plan.items.map((p,i)=>({p,i})).filter(({p,i})=>ctx.item===null?p.date>=ctx.today:ctx.item===i)
}
const itemName=(p:Placement)=>p.title+" · "+networks[p.channel]+" · "+displayDate(p.date)
function focused(ctx:Context,value:"tone"|"topic"|"goal"|"timing"):Answer{
  if(value==="tone")return ask("tone","რომელი სიტყვა ან ფრაზა ჟღერს შენთვის უცხოდ? შეგიძლია შენი სიტყვებითაც მითხრა, როგორ იტყოდი.")
  if(value==="topic")return ask("topic",ctx.kind==="strategy"?"რა გინდა გაიგოს აუდიტორიამ ბრენდზე პირველ რიგში?":ctx.item===null?"რა უნდა იყოს ამ კვირის მთავარი ამოცანა?":"რაზე ვისაუბროთ ამ პუბლიკაციაში?")
  if(value==="timing")return clarify("რომელი დღე უფრო გამოგადგება ამ კვირაში?")
  return clarify("რას ანიჭებ ახლა უპირატესობას?",(Object.keys(priorities) as Priority[]).map(priority=>({
    label:priorities[priority],do:{kind:"strategy" as const,priority,preview:true,format:ctx.kind==="strategy"?ctx.plan.format:"single"}
  })))
}
export function selectChoice(ctx:Context,choice:Choice):Answer{
  const action=choice.do
  if(action.kind==="keep")return {outcome:"declined",reply:"არსებული გადაწყვეტილება ძალაში რჩება.",choices:[]}
  if(action.kind==="focus")return focused(ctx,action.value)
  if(action.kind==="strategy"){
    if(ctx.kind!=="strategy")throw Error("Invalid strategy context")
    if(action.preview)return strategyPreview(ctx.plan,action.priority,action.format)
    return {outcome:"revised",reply:"განახლებული წინადადება მზადაა. მის დასამტკიცებლად გადახედე ცვლილებას და აირჩიე „ვეთანხმები“.",change:action,choices:[]}
  }
  if(ctx.kind!=="week"||!ctx.editable)return answer("ეს გეგმა ამჟამად მხოლოდ დათვალიერებისთვისაა ხელმისაწვდომი. გადაამოწმე თარიღი, სტრატეგია და დაკავშირებული არხები.")
  if(action.kind==="acceptWeek"){
    if(!ctx.canAccept)return answer("კვირის გეგმის დამტკიცებამდე მოქმედი სტრატეგია გვჭირდება.")
    return {outcome:"accepted",change:action,reply:"კვირის გეგმა დამტკიცებულია. პოსტების გამოქვეყნება ცალკე მოქმედებას მოითხოვს.",choices:[]}
  }
  if(action.kind==="title"&&(!ctx.plan.items[action.index]||ctx.plan.items[action.index]!.date<ctx.today))
    return answer("გასულ პუბლიკაციას ვერ შევცვლით. გეგმა უცვლელია.")
  if(action.kind==="focusWeek"||action.kind==="title")
    return {outcome:"updated",change:action,choices:[],reply:action.kind==="focusWeek"?"ამ კვირის ამოცანა შევცვალე. სტრატეგია უცვლელია.":"პუბლიკაციის თემა შევცვალე. გადავხედოთ მის დასაბუთებასაც."}
  const items=action.indexes.map(i=>ctx.plan.items[i])
  if(!items.length||items.some(item=>!item||item.date<ctx.today))return answer("გასულ თარიღს ვერ შევცვლით. გეგმა უცვლელია.")
  if(action.kind==="move"){
    if(action.date<ctx.today||action.date<ctx.start||action.date>shift(ctx.start,6))return answer("ეს თარიღი ამ კვირის დარჩენილ დღეებში არ შედის. გეგმა უცვლელია.")
    if(items.every(p=>p!.date===action.date))return answer("ეს თარიღი უკვე მითითებულია გეგმაში.")
    return {outcome:"moved",change:action,choices:[],reply:"კვირის გეგმაში თარიღი შევცვალე. "+(items.length===1?items[0]!.title:"არჩეული პუბლიკაციები")+" · "+displayDate(action.date)+"."}
  }
  return {outcome:"updated",change:action,choices:[],reply:action.kind==="omit"?
    "არჩეული პუბლიკაცია ამ კვირის გეგმიდან ამოვიღე. სტრატეგია უცვლელია.":"ფორმატი შევცვალე. ახალი ფორმატია „"+formatLabel(action.format,items.map(p=>p!.channel))+"“."}
}
function strategyPreview(plan:Plan,priority:Priority,format:Plan["format"]):Answer{
  if(priority===plan.priority&&format===plan.format)return answer("ეს მიმართულება უკვე გათვალისწინებულია. "+plan.objective+" "+plan.rationale)
  const reason=priority!==plan.priority?(priority==="awareness"?"მთავარ მაჩვენებლად ნახვებს ავიღებთ, რომ მასალის გავრცელებას დავაკვირდეთ.":
    priority==="dialogue"?"დავაკვირდებით, რამდენად ხშირად ერთვებიან მკითხველები საუბარში.":"დავინტერესების შესაფასებლად შეკითხვებს დავაკვირდებით. მხოლოდ ჩართულობით გაყიდვებს ვერ შევაფასებთ."):
    format==="series"?"თემას რამდენიმე ნაწილად გავშლით, რათა მკითხველს პასუხის დრო ჰქონდეს.":"ერთ პოსტში მოვყვებით დასრულებულ ამბავს, რომ მკითხველს გაგრძელების ლოდინი არ დასჭირდეს."
  return suggest("შემოთავაზებული მიმართულება — "+priorities[priority]+" · "+(format==="series"?"პოსტების სერია":"დამოუკიდებელი პოსტები")+". "+reason+" დამტკიცებამდე მოქმედი სტრატეგია უცვლელია.",
    {kind:"strategy",priority,format},"წინადადების მომზადება")
}
function strategyAnswer(ctx:Extract<Context,{kind:"strategy"}>,s:string):Answer{
  const p=ctx.plan
  if(/(შედეგ|მონაცემ|შეფას|ზღვარ|წარმატ|წარუმატ|სუსტი კვირ|ცუდი კვირ|ვინარჩუნ|ვცვლით|მაჩვენებ)/.test(s))
    return answer((ctx.review||historyFact(ctx.frame))+" "+rule(p.threshold))
  if(/რატომ|რისთვის|როგორ შე/.test(s))return answer(p.rationale+" მთავარი მაჩვენებელი — "+measures[p.signal]+". "+historyFact(ctx.frame))
  const targets:Priority[]=[]
  if(/ცნობადობ|ხილვადობ|გავრცელებ|გაცნობა/.test(s))targets.push("awareness")
  if(/დიალოგ|ჩართულობ|კომენტარ|საუბრის დაწყება/.test(s))targets.push("dialogue")
  if(/გაყიდვ|შეკვეთ|მოთხოვნ|შეთავაზებ|მომხმარებლის დაინტერესებ/.test(s))targets.push("demand")
  if(/აღარ|არ მინდა|ნუ |არ გვინდა/.test(s)||targets.length>1)return focused(ctx,"goal")
  const format=/სერი|ნაწილებად/.test(s)?"series":/ცალკე პოსტ|დამოუკიდებელ|ერთ პოსტ/.test(s)?"single":p.format
  if(targets.length||format!==p.format)return strategyPreview(p,targets[0]??p.priority,format)
  if(/აუდიტორი|მომხმარებელი შეიცვალა/.test(s))return ask("audience","ვის გვინდა მივმართოთ ახლა და რა უნდა შეიცვალოს ამ ადამიანებისთვის?")
  if(/მიზან|მიზნ|პრიორიტეტ|მიმართულებ/.test(s))return focused(ctx,"goal")
  if(/რას ვაკეთებთ|რას ვაპირებთ|რისი მიღწევა/.test(s))return answer(p.objective+" "+p.path.join(" "))
  return clarify("რომელი ნაწილი გეჩვენება შესაცვლელი — მიზანი, თემა თუ საუბრის ტონი?",[
    {label:"მიზანი",do:{kind:"focus",value:"goal"}},{label:"თემა",do:{kind:"focus",value:"topic"}},{label:"ტონი",do:{kind:"focus",value:"tone"}}
  ])
}
function weeklyAnswer(ctx:WeekContext,raw:string,s:string):Answer{
  const {plan,start,today}=ctx
  const list=pick(ctx)
  const singled=list.length===1?list[0]:undefined
  const days=[...new Set(s.split(" ").map(dayIndex).filter(i=>i>=0))]
  const date=days.length===1?shift(start,days[0]!):""
  const ref=singled?.p??(date?list.find(({p})=>p.date===date)?.p:undefined)
  if(/რატომ|რისთვის|რაში გვჭირდება|რა აზრი|რაზე დაყრდნობით/.test(s)){
    if(ref&&!/რაოდენობა|ამდენი|ცოტა|ბევრი/.test(s))
      return answer(ref.title+" · "+displayDate(ref.date)+". "+ref.why+" "+plan.focus)
    return answer(plan.focus+" "+plan.basis+" "+plan.items.map(p=>displayDate(p.date)+" — "+p.why).join(" "))
  }
  if(/რას დავაკვირდ|შედეგ|შევაფას|მაჩვენებელ/.test(s))return answer(plan.watch||plan.basis||plan.focus)
  if(/რამდენი|რამდენჯერ|რა დღე/.test(s))return answer("გეგმაშია "+plan.items.length+" პუბლიკაცია. "+plan.items.map(itemName).join(". "))
  if(/(არ მინდა გადატანა|არ გადავიტან|ნუ გადაიტან|არ შეცვალ|არ გადამიტან|არ გვინდა გადატანა|არ გადავდოთ|დავტოვოთ როგორც)/.test(s))
    return answer("თარიღებს უცვლელად ვტოვებთ.")
  if(!ctx.editable)return answer("ამ გეგმას ახლა ვერ შევცვლით. გადაამოწმე თარიღი, სტრატეგია და არხები.")
  if(!list.length||list.every(({p})=>p.date<today))return answer("ამ არჩევანში მომავალი პუბლიკაცია აღარ არის. გეგმა უცვლელია.")
  if(/(შემდეგ კვირ|მომავალ კვირ|მომდევნო კვირ|სხვა კვირ)/.test(s))return answer("ეს მოთხოვნა სხვა კვირას ეხება. გახსენი სასურველი კვირა. მიმდინარე გეგმა უცვლელია.")
  if(days.length>1)return focused(ctx,"timing")
  if(date){
    if(date<today)return clarify("ეს დღე უკვე გავიდა. რომელი დარჩენილი დღე შევარჩიოთ?")
    const word=labels[days[0]!]!
    if(!singled){
      const choices:Choice[]=list.filter(({p})=>p.date!==date).map(({p,i})=>({label:itemName(p),do:{kind:"move",indexes:[i],date}}))
      if(!choices.length)return answer("ეს თარიღი უკვე მითითებულია გეგმაში.")
      if(choices.length>1)choices.push({label:"ყველა დარჩენილი პუბლიკაცია",do:{kind:"move",indexes:list.map(({i})=>i),date}})
      return clarify("რომელი პუბლიკაცია გადავიტანოთ "+word+"? არჩევისას მხოლოდ კვირის გეგმა შეიცვლება.",[...choices,keep])
    }
    const {p,i}=singled
    if(p.date===date)return answer("ეს პუბლიკაცია უკვე დაგეგმილია "+word+". "+p.why)
    const change:Change={kind:"move",indexes:[i],date}
    const collision=plan.items.some(q=>q.date===date&&q.channel===p.channel)
    if(exactMove(raw)&&!collision&&(ctx.item!==null||plan.items.length===1))return selectChoice(ctx,{label:"",do:change})
    const diff=date>p.date?"მოგვიანებით გამოქვეყნების შემთხვევაში გამოხმაურებისთვის ნაკლები დრო დარჩება.":"უფრო ადრე გამოქვეყნება გამოხმაურების შესაფასებლად მეტ დროს დაგვიტოვებს."
    return suggest("გეგმაში ახლა მითითებულია "+displayDate(p.date)+". "+p.why+" "+(collision?"ამ არხზე იმავე დღეს უკვე გვაქვს პუბლიკაცია. ":diff+" ")+
      "არ გვაქვს საკმარისი მონაცემი იმის სათქმელად, რომ "+word+" შედეგი უკეთესი იქნება.",change,word+" გადავიტანოთ")
  }
  const omit=/მოვერიდოთ|ამოვიღოთ|ამოიღე|ამოშალე|არ დავდოთ|არ გამოვაქვეყნოთ|გავაჩეროთ/.test(s)
  const format:Placement["format"]|null=/ვიდეო\s*სთორ/.test(s)?"video_story":/ვიდეო\s*პოსტ/.test(s)?"video":/ვიდეო|რილს/.test(s)?"reel":/კარუსელ/.test(s)?"carousel":/ფოტო/.test(s)?"image":/სთორ/.test(s)?"story":/მხოლოდ ტექსტ/.test(s)?"text":null
  if(omit||format){
    const option=(i:number):Change=>omit?{kind:"omit",indexes:[i]}:{kind:"format",indexes:[i],format:format!}
    if(!singled)return clarify(omit?"რომელი პუბლიკაცია ამოვიღოთ მხოლოდ ამ კვირის გეგმიდან?":"რომელი პუბლიკაციის ფორმატი შევცვალოთ? ფორმატი — "+formatLabel(format!,list.map(({p})=>p.channel))+".",
      [...list.map(({p,i})=>({label:itemName(p),do:option(i)})),keep])
    if(!omit&&formatLabel(format!,[singled.p.channel])===formatLabel(singled.p.format,[singled.p.channel]))return answer("ეს ფორმატი უკვე შერჩეულია. "+singled.p.why)
    return suggest(omit?"თუ ამ კვირაში ამ თემას გამოვტოვებთ, გეგმაში "+(plan.items.length-1)+" პუბლიკაცია დარჩება. სტრატეგია უცვლელი იქნება.":
      "შევცვალოთ მხოლოდ ამ პუბლიკაციის ფორმატი — "+formatLabel(singled.p.format,[singled.p.channel])+" → "+formatLabel(format!,[singled.p.channel])+". თარიღი უცვლელი დარჩება.",
      option(singled.i),omit?"ამ კვირიდან ამოვიღოთ":"ფორმატი შევცვალოთ")
  }
  if(/ცოტა|ბევრი|სიხშირ|დამატებ/.test(s))return answer(plan.focus+" "+plan.items.map(p=>p.why).join(" ")+" დამატებით რა უნდა გაიგოს მკითხველმა ან რომელი სათქმელი მეორდება?")
  if(/გადავიტან|გადაიტან|ადრეა|გვიანია|თარიღ|სხვა დღე/.test(s))return focused(ctx,"timing")
  return clarify("უფრო ის გაწუხებს, რაზე ვსაუბრობთ, თუ როგორ ვამბობთ სათქმელს?",[
    {label:"თემა",do:{kind:"focus",value:"topic"}},{label:"ტონი",do:{kind:"focus",value:"tone"}},{label:"დრო",do:{kind:"focus",value:"timing"}}
  ])
}
// Transliterated weekdays and common Georgian verbs are also useful to
// people typing on a Latin keyboard. Only native exact commands execute directly.
const aliases:Record<string,string>={
  orsabats:"ორშაბათს",orshabats:"ორშაბათს",samshabats:"სამშაბათს",samsabats:"სამშაბათს",otxshabats:"ოთხშაბათს",otxsabats:"ოთხშაბათს",
  xutshabats:"ხუთშაბათს",xutsabats:"ხუთშაბათს",paraskevs:"პარასკევს",shabats:"შაბათს",kviras:"კვირას",
  ratom:"რატომ",gadavitanot:"გადავიტანოთ",gadayitane:"გადაიტანე",ar:"არ",minda:"მინდა"
}
export function respond(ctx:Context,text:string,previous?:{followup?:Followup|null;outcome:string;choices:Choice[]}):Answer{
  const s=normalize(text).split(" ").map(w=>Object.hasOwn(aliases,w)?aliases[w]!:w).join(" ")
  if(previous?.outcome==="clarify"){
    const prior=previous.choices
    const match=prior.filter(o=>normalize(o.label)===s)
    if(match.length===1&&match[0]!.do.kind==="focus")return selectChoice(ctx,match[0]!)
    const selected=/^(პირველი|პირველი პოსტი|1)$/.test(s)?0:/^(მეორე|მეორე პოსტი|2)$/.test(s)?1:/^(ორივე|ყველა)$/.test(s)?prior.findIndex(o=>o.do.kind==="move"&&o.do.indexes.length>1):-1
    const candidate=prior[selected]
    if(candidate?.do.kind==="move")return suggest("არჩეულია "+candidate.label+". ახალი თარიღი — "+displayDate(candidate.do.date)+".",candidate.do,"გადავიტანოთ")
    if(previous.followup&&!prior.length&&!text.includes("?")&&!/რატომ|როგორ|არ ვიცი|რას მირჩევ|შევცვალოთ|არ მინდა|არ შეცვალ|გადაიტან|გადავიტან/.test(s)&&
      !s.split(" ").some(w=>dayIndex(w)>=0)&&s.length>4&&text.length<=480){
      if(ctx.kind==="strategy"){
        return suggest("შევიტანოთ ეს შენიშვნა სტრატეგიის მონახაზში? მიზანი და ფორმატი იგივე დარჩება. დამტკიცებამდე მოქმედი მიმართულება არ შეიცვლება.",
          {kind:"strategy",priority:ctx.plan.priority,format:ctx.plan.format},"წინადადების მომზადება")
      }
      if(ctx.editable&&ctx.item!==null&&ctx.plan.items[ctx.item]!.date>=ctx.today&&text.length<=240&&previous.followup==="topic")
        return suggest("ამ პუბლიკაციის თემად შევიტანოთ „"+text+"“? თარიღი და არხი იგივე დარჩება.",{kind:"title",index:ctx.item,text},"თემის შეცვლა")
      if(ctx.editable&&ctx.item===null&&previous.followup==="topic")
        return suggest("ამ კვირის ამოცანად შევიტანოთ „"+text+"“? პუბლიკაციებს ცალკე გადავხედავთ.",{kind:"focusWeek",text},"ამოცანის შეცვლა")
      if(previous.followup==="tone")return answer("ტონზე შენი მითითება ამ საუბარში შევინახე. პოსტის ტექსტის მომზადებისას შეგვიძლია დავუბრუნდეთ. ბრენდის საერთო წესი უცვლელია.")
    }
  }
  if(/^(არა|არ შევცვალოთ|უცვლელად დავტოვოთ|დავტოვოთ|როგორც არის ისე დავტოვოთ)$/.test(s))return selectChoice(ctx,keep)
  if(/^(კი|კარგი|ვეთანხმები|დიახ)$/.test(s))return answer("დასადასტურებლად აირჩიე შესაბამისი ღილაკი. შენი შეტყობინებით გეგმა არ შეცვლილა.")
  if(/(ტონს|ტონი|ჟღერს|ჩვენს სტილს)/.test(s))return focused(ctx,"tone")
  return ctx.kind==="strategy"?strategyAnswer(ctx,s):weeklyAnswer(ctx,text,s)
}
