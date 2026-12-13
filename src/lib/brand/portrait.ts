import type { Snapshot } from "../preview/website"

export type AnswerKey="topic"|"voice"
export const voices={formal:"თქვენობით",informal:"შენობით"} as const
export function validAnswer(key:string,value:string){
  if(key==="voice")return Object.hasOwn(voices,value)
  return key==="topic" && value.trim().length>=3 && value.length<=180 && !/\p{Cc}/u.test(value)
}
export type Evidence={
  host:string
  site:Snapshot|null
  observed:string
  status:"checking"|"ready"|"unavailable"|"insufficient"|"waiting"|"deferred"|"absent"
  saved:boolean
  accounts:{name:string;channel:string}[]
  answers:Record<AnswerKey,{value:string;version:string}|null>
  history:{date:string;text:string}[]
}
export type Source="web"|"social"|"team"
export type Finding={
  key:"identity"|AnswerKey
  name:string
  short:string
  links:Source[]
  state:"idea"|"confirmed"|"open"
  title:string
  why:string
  sample:string
}

const normalized=(s:string)=>s.trim().normalize().toLowerCase().replace(/\s+/g," ")
const excerpt=(s:string)=>s.length>100?s.slice(0,97)+"…":s
export function findings(name:string,e:Evidence):Finding[]{
  const {site,accounts,answers}=e
  const informal=answers.voice?.value==="informal"
  const other=accounts.find(a=>normalized(a.name)!==normalized(name))
  const identityLinks:Source[]=["team"]
  if(accounts.length)identityLinks.push("social")
  if(site?.name)identityLinks.push("web")
  const names=[name,other?.name]
  const identity:Finding={
    key:"identity",name:"ბრენდის წარდგენა",short:"წარდგენა",state:"idea",links:identityLinks,
    title:other?"პირველ გაცნობაზე ორივე სახელს ერთად გამოვიყენებდით.":site||accounts.length?
      "პოსტში ბრენდს იმ სახელით წარვადგენდით, რომლითაც პროფილი შეავსე.":"პირველი ორიენტირი ბრენდის სახელია.",
    why:other?"პროფილში წერია „"+name+"“, "+other.channel+"-ზე კი „"+other.name+"“. მათი ერთად ხსენება მკითხველს ბრენდის ამოცნობაში დაეხმარება.":
      accounts.length?"დაკავშირებული ანგარიშისა და პროფილის სახელები ემთხვევა.":site?"მთავარ გვერდზე მითითებულია „"+site.name+"“. პროფილის სახელია „"+name+"“.":"პროფილში მითითებულია „"+name+"“. სხვა წყაროებთან შედარებისთვის ჯერ საკმარისი ინფორმაცია არ გვაქვს.",
    sample:other?names.join(" · "):name
  }
  // A heading can suggest a topic. It is not proof of demand or a customer quotation.
  const heading=site?.topics.find(t=>t.length<=85&&!/^(მთავარი|ჩვენ შესახებ|კონტაქტი|home|menu|contact|about us|cookie|კალათა|შესვლა)$/iu.test(t.trim()))
  const topic=answers.topic?.value||heading
  const topicLinks:Source[]=answers.topic?["team"]:heading?["web"]:[]
  if(topic&&answers.voice)topicLinks.push("team")
  const content:Finding={
    key:"topic",name:"პოსტის თემა",short:"თემა",links:[...new Set(topicLinks)],
    state:answers.topic?"confirmed":heading?"idea":"open",
    title:topic?"„"+topic+"“":"რომელი თემით დავიწყოთ საუბარი თქვენს აუდიტორიასთან?",
    why:answers.topic?"ეს თემა შენ მიუთითე. პოსტის დასაწყისში მკითხველის შეკითხვას გამოვკვეთდით.":
      heading?"ეს სათაური ვებსაიტის მთავარ გვერდზე ვნახეთ. ჯერ არ ვიცით, რამდენად აინტერესებს თემა მკითხველს.":"საიმედო თემის შესარჩევად მეტი ინფორმაცია გვჭირდება. შეგიძლია ერთი საკითხი დაასახელო.",
    sample:topic?"დღის თემა — "+excerpt(topic)+". "+(informal?"პირველ რიგში რისი გაგება გინდა?":"პირველ რიგში რისი გაგება გსურთ?"):"თემის შერჩევის შემდეგ აქ პოსტის დასაწყისს ნახავ."
  }
  const voice:Finding={
    key:"voice",name:"საუბრის ტონი",short:"ტონი",links:answers.voice?["team"]:[],
    state:answers.voice?"confirmed":"open",
    title:answers.voice?"მკითხველს "+(informal?voices.informal:voices.formal)+" მივმართავთ.":"როგორ მივმართოთ მკითხველს?",
    why:answers.voice?"მიმართვის ფორმა შენ დააზუსტე. ეს არჩევანი პოსტის მაგალითშიც აისახა.":"მიმართვის ფორმა გავლენას ახდენს ყოველი პოსტის ტექსტზე. დაზუსტებამდე ნეიტრალურ ფორმას გამოვიყენებთ.",
    sample:!answers.voice?"რა კითხვები ჩნდება ყველაზე ხშირად?":informal?"რომელი საკითხი გაინტერესებს ყველაზე მეტად? მოგვწერე კომენტარში.":"რომელი საკითხი გაინტერესებთ ყველაზე მეტად? მოგვწერეთ კომენტარში."
  }
  if(!answers.voice&&topic)content.sample="დღის თემა — "+excerpt(topic)+". რა არის ყველაზე მნიშვნელოვანი ამ საკითხზე?"
  return [identity,content,voice]
}
