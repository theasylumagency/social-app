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
  questions:{id:"audience"|"priority"|"delivery"|"onsite";evidence:string;alternative:string}[]
}

const offerQuestion: IntakeQuestion = {
  id:"offer",required:true,
  text:"რა პროდუქტს ან მომსახურებას სთავაზობ მომხმარებელს?",
  reason:"ერთი მაგალითი დაგვეხმარება, სწორად შევარჩიოთ კვლევის მიმართულება."
}
const audienceQuestion: IntakeQuestion = {
  id:"audience",required:false,
  text:"ბოლოს ვინ მოგმართა და რა სჭირდებოდა?",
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
  const suggested=simpleName(suggestion?.name??"")
  const name=!input.website?input.name:(suggested&&excerpts.slice(0,2).some(s=>
    s.toLowerCase().includes(suggested.toLowerCase()))?suggested:fallbackName)
  const description=trim(source.description)
  const addressed=/(?:\p{L}+სთვის|ვემსახურებ|ჩვენი მომხმარებლ|ჩვენი კლიენტ|თქვენი ბიზნეს|\b(?:for|customers|clients)\b)/iu
  const claim=(s:string)=>plain(s)&&!s.includes("?")&&/[ა-ჰ]/u.test(s)
  // A place or a product is not evidence for an inferred group of customers.
  const supportsCustomer=(text:string,quote:string)=>{
    if(!backed(quote))return false
    if(!/[ა-ჰ]/u.test(quote))return true
    const terms=(text.match(/[ა-ჰ]{4,}/gu)??[]).filter(word=>!/(მომხმარებლ|კლიენტ|მყიდველ|მსურველ)/u.test(word))
    return terms.some(word=>quote.includes(word.slice(0,4)))&&!/^\S+ში$/u.test(trim(quote))
  }
  let offer="",audience=""
  if(suggestion){
    if(claim(suggestion.offer)&&backed(suggestion.offerQuote))offer=clip(trim(suggestion.offer),240)
    if(claim(suggestion.audience)&&supportsCustomer(suggestion.audience,suggestion.audienceQuote))audience=clip(trim(suggestion.audience),140)
  }
  // A missing citation should discard the generated claim, not a service
  // already described in the source. Never replace that with a compulsory form.
  const concrete=/მომსახურებ|წარმოებ|მიწოდებ|ვ(ამზადებ|თავაზობ|ყიდი|ქმნი|ატარებ|აკეთებ|აშენებ|ზრუნავ)|ამზადებს|ზრუნავს|მართვ|გაყიდვ|შეკვეთ|სწავლება|\b(?:offer|build|sell|provide|make|design|delivery|services)\b/iu
  if(!offer&&plain(description)&&description.length>=12&&
    (!suggestion||concrete.test(description)||addressed.test(description))){
    const first=description.split(/(?<=[.!?])\s+/u)[0]!
    offer=clip(concrete.test(first)&&first.length>=12?first:description,240)
  }
  const questions:IntakeQuestion[]=[]
  if(!offer)questions.push(offerQuestion)
  else if(!audience&&!addressed.test(description))
    questions.push(audienceQuestion)

  // The model selects a missing decision. Only reviewed Georgian copy and
  // verifiable names of the two lines of work can appear in a question.
  for(const q of suggestion?.questions??[]){
    if(!offer||!backed(q.evidence)||!plain(q.evidence))continue
    if(q.id==="priority"&&!questions.some(p=>p.id==="priority")&&plain(q.alternative)&&backed(q.alternative)){
      const a=trim(q.evidence),b=trim(q.alternative)
      if(a.length>48||b.length>48||a.includes(b)||b.includes(a)||/[?!]/.test(a+b))continue
      questions.push({id:"priority",required:false,
        text:"„"+a+"“ და „"+b+"“ — რომელი მიმართულებით გინდა მეტი მომხმარებლის მოზიდვა?",
        reason:"ამ პასუხით შევარჩევთ, რომელ მიმართულებას დავუთმოთ პირველი კვირა."})
    }
    // A workshop or store at a fixed address need not travel to a customer.
    const delivery=q.id==="delivery"&&/მიწოდებ|მიტან|მიგვაქვს|მიგიტან|ვაწვდით|გზავნ|კურიერ|deliver|ship/iu.test(q.evidence)
    const mobile=q.id==="onsite"&&/გამოძახებ|გასვლით|ადგილზე მისვლ|ბინაზე|მოვდივართ|home visits?|on[ -]site/iu.test(q.evidence)
    if((delivery||mobile)&&!questions.some(p=>p.id==="market")){
      questions.push({id:"market",required:false,
        text:delivery?"სად აწვდი შეკვეთებს?":"რომელ ქალაქებსა თუ რაიონებში შეგიძლია მომსახურების გაწევა?",
        reason:"ეს დაგვეხმარება, იმ ადამიანებს მივმართოთ, ვისაც შენი შეთავაზებით სარგებლობა შეუძლია."})
    }
  }
  return {name,offer,audience,questions:questions.slice(0,2)}
}
