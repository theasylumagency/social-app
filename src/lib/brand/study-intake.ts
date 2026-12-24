import type { HomepageCard } from "../preview/website"
import type { StudyInput } from "./initial-study"

export type IntakeQuestion = {
  id:"offer"|"audience"|"priority"|"market"
  text:string
  reason?:string
  required:boolean
}
export type IntakeBrief = {name:string;offer:string;audience:string;questions:IntakeQuestion[]}
export type IntakeSource = {name:string;title:string;description:string;headings:string[];context:string}
export type IntakeSuggestion = {
  name:string
  offer:string
  offerQuote:string
  audience:string
  audienceQuote:string
  questions:Omit<IntakeQuestion,"required">[]
}

const offerQuestion: IntakeQuestion = {
  id:"offer",required:true,
  text:"რა პროდუქტს ან მომსახურებას სთავაზობ მომხმარებელს?",
  reason:"ერთი მაგალითი დაგვეხმარება, სწორად შევარჩიოთ კვლევის მიმართულება."
}
const audienceQuestion: IntakeQuestion = {
  id:"audience",required:false,
  text:"ვინ მოგმართა ბოლოს და რაში დასჭირდა შენი დახმარება?",
  reason:"ერთი შემთხვევაც დაგვეხმარება. თუ ახლა იწყებ, შეგიძლია აღწერო, ვის შეიძლება გამოადგეს შენი შეთავაზება."
}

const trim=(s:string)=>s.normalize().replace(/\s+/gu," ").trim()
const protectedText=/[<>@\p{Cc}\p{Cf}]|https?:|www\.|პაროლ|პირადი ნომ|საბანკო ბარათ|საიდუმლო გასაღ|დადასტურების კოდ|ავტორიზაციის კოდ|password|one[ -]time code|access token|api key|[0-9]{7}/iu
const plain=(s:string)=>s.isWellFormed()&&!protectedText.test(s)
const clip=(s:string,n:number)=>s.length<=n?s:s.slice(0,n-1).replace(/\s+\S*$/u,"").replace(/[\uD800-\uDBFF]$/u,"")+"…"
const simpleName=(s:string)=>{
  const fragments=trim(s).split(/\s+(?:[-–—·|]|::)\s+|\s*\|\s*/u)
  return fragments.find(v=>v.length>0&&v.length<=100&&plain(v)&&!/^(home(?:page)?|welcome|მთავარი(?: გვერდი)?|საწყისი გვერდი)$/iu.test(v))??""
}

// Keep the full website and owner separate. No account identifier, URL, image,
// credentials, or tracking attributes belong in the inference input.
export function intakeSource(input:StudyInput,card:HomepageCard|null):IntakeSource{
  return card?{name:card.site.name,title:card.title,description:card.site.description,
    headings:card.site.topics,context:card.context?.slice(0,2000)??""}
    :{name:input.name,title:"",description:input.notes,headings:[],context:""}
}

// These are review suggestions, never owner notes. When inference isn't available
// show only a direct source excerpt. Don't turn an imagined buyer into a fact.
export function intakeBrief(input:StudyInput,source:IntakeSource,suggestion?:IntakeSuggestion):IntakeBrief {
  const excerpts=[source.name,source.title,source.description,...source.headings,source.context].map(trim)
  const backed=(quote:string)=>trim(quote).length>=4&&excerpts.some(s=>s.includes(trim(quote)))
  const fallbackName=simpleName(source.name)||simpleName(source.title)||input.name
  const suggested=trim(suggestion?.name??"")
  const name=!input.website?input.name:(suggested.length<=100&&plain(suggested)&&suggested&&
    excerpts.some(s=>s.toLowerCase().includes(suggested.toLowerCase()))?suggested:fallbackName)
  let offer="", audience=""
  const questions:IntakeQuestion[]=[]
  if(suggestion){
    if(plain(suggestion.offer)&&backed(suggestion.offerQuote))offer=clip(trim(suggestion.offer),240)
    if(plain(suggestion.audience)&&backed(suggestion.audienceQuote))audience=clip(trim(suggestion.audience),140)
    for(const q of suggestion.questions){
      if(questions.some(prev=>prev.id===q.id)||q.id==="offer"&&offer||q.id==="audience"&&audience)continue
      if(!plain(q.text)||!/[ა-ჰ]/u.test(q.text)||!q.text.endsWith("?")||q.text.length>140)continue
      const reason=q.reason&&plain(q.reason)&&q.reason.length<=150?q.reason:""
      questions.push({id:q.id,text:q.text,required:q.id==="offer",...(reason?{reason}:{})})
    }
  }else{
    const description=trim(source.description)
    if(plain(description)&&description.length>=12)offer=clip(description,240)
    // A grammatical marker alone (e.g. "ჩვენთვის") cannot identify a buyer.
    // Keep any audience detail inside the original excerpt in fallback mode.
    const addressed=/(?:\p{L}+სთვის|ვემსახურებ|ჩვენი მომხმარებლ|ჩვენი კლიენტ|\b(?:for|customers|clients)\b)/iu
    if(offer&&!addressed.test(description))questions.push(audienceQuestion)
  }
  if(!offer&&!questions.some(q=>q.id==="offer"))questions.unshift(offerQuestion)
  questions.sort((a,b)=>Number(b.required)-Number(a.required))
  return {name,offer,audience,questions:questions.slice(0,2)}
}
