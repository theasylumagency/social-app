import { createHmac, timingSafeEqual } from "node:crypto"
import type { Pool } from "pg"
import { runStudyIntake } from "../../worker/study-intake"
import { domain, homepageCard, type HomepageCard } from "../preview/website"
import type { StudyInput } from "./initial-study"
import { intakeBrief, intakeSource, type IntakeBrief, type IntakeSource, type IntakeSuggestion } from "./study-intake"

export type CheckedSite = {
  url:string
  title:string
  description:string
  heading:string
  icon:string|null
  image:string|null
  warning:string
  token:string
}

export type StudyIntake = CheckedSite & IntakeBrief
type Suggest=(source:IntakeSource)=>Promise<IntakeSuggestion|undefined>
const headers={"Cache-Control":"private, no-store"}
const message=(text:string,status:number,issue="invalid")=>Response.json({message:text,issue},{status,headers})
const ttl=15*60_000
const active=new Set<string>()
const normalize=(text:string)=>text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"")
const words=(text:string)=>new Set(text.toLowerCase().match(/[\p{L}]{5,}/gu)?.map(w=>w.slice(0,5)))

// A difference is a prompt to check, never a declaration that this business
// must own a matching domain. Plenty of brands trade under a different name.
export function siteWarning(input:StudyInput,card:HomepageCard){
  const host=domain(input.website)
  const name=normalize(input.name)
  const title=normalize(card.title+" "+card.site.name)
  const stem=host.split(".")[0]!
  if(name===normalize(host)||!name)
    return "ბრენდის სახელი ვებსაიტის მისამართიდან ავიღეთ. გადაამოწმე, რომ ნაჩვენები გვერდი შენს ბიზნესს ეკუთვნის."
  if(!title.includes(name)&&!normalize(stem).includes(name))
    return "ბრენდის სახელი საიტის სათაურსა და მისამართში ვერ ვიპოვეთ. გადაამოწმე მისამართი, განსაკუთრებით ასოების თანმიმდევრობა."
  const notes=words(input.notes),site=words([card.site.description,...card.site.topics].join(" "))
  if(notes.size>=5&&site.size>=5&&![...notes].some(word=>site.has(word)))
    return "შენს აღწერასა და საიტის მოკლე ტექსტს შორის საერთო საკვანძო სიტყვები ვერ ვიპოვეთ. ორივე ერთსა და იმავე ბიზნესს ეხება?"
  return ""
}

// Bind every editable field, the user and the need for acknowledgement. A
// preview neither reserves a study nor stores a customer's unconfirmed text.
function sign(owner:string,input:StudyInput,expires:number,warn:boolean){
  const key=process.env.BETTER_AUTH_SECRET
  if(!key||key.length<32)throw Error("missing signer")
  return createHmac("sha256",key).update(JSON.stringify(["study:review:v1",owner,input.website,
    input.name,input.notes.replace(/\r\n?/g,"\n"),input.topic??"",input.voice??"",expires,warn,
    ...(input.ownerComparisons?[input.ownerComparisons]:[])])).digest("hex")
}

function signed(owner:string,input:StudyInput,warning:string,expires:number){
  return [expires,warning?"1":"0",sign(owner,input,expires,!!warning)].join(".")
}

// Website checks and intake share one bounded reader and concurrency guard.
// A time-out in the preliminary model must not discard a usable homepage.
async function review(owner:string,input:StudyInput,read:typeof homepageCard,brief:boolean,suggest?:Suggest){
  if(!owner||(!input.website&&!brief))return message("გადაამოწმე ვებსაიტის მისამართი.",400)
  if(active.size>=5||active.has(owner))return message("მიმდინარეობს გადამოწმება. ცოტა ხანში სცადე ხელახლა.",429,"busy")
  active.add(owner)
  try{
    const card=input.website?await read(input.website):null
    if(card&&domain(card.site.url)!==domain(input.website))throw Error("different website")
    const source=intakeSource(input,card)
    const draft=brief?intakeBrief(input,source,await suggest?.(source).catch(()=>undefined)):null
    const checked=draft&&card?{website:input.website,name:draft.name,notes:""}:input
    const warning=card?siteWarning(checked,card):""
    const result:CheckedSite={
      url:card?.site.url??"",title:card?.title??"",heading:card?.site.topics[0]??"",
      description:card?.site.description??"",icon:card?.icon??null,image:card?.image??null,
      warning,token:card?signed(owner,checked,warning,Date.now()+ttl):""
    }
    return Response.json({...result,...draft},{headers})
  }catch(e){
    if(e instanceof Error&&e.message==="missing signer")return message("გადამოწმება დროებით მიუწვდომელია. სცადე მოგვიანებით.",503,"technical")
    return message("ვებსაიტი ვერ წავიკითხეთ. შეამოწმე მისამართი ან მოკლედ აღწერე შენი საქმიანობა. უფასო კვლევა არ დაგიხარჯავს.",422,"website")
  }finally{active.delete(owner)}
}

export function studyPreview(owner:string,input:StudyInput,read=homepageCard){
  return review(owner,input,read,false)
}
export function studyIntake(owner:string,input:StudyInput,suggest?:Suggest,read=homepageCard){
  return review(owner,input,read,true,suggest)
}

export function prepareStudyIntake(pool:Pool,owner:string,input:StudyInput,enabled:boolean){
  return studyIntake(owner,input,enabled?source=>runStudyIntake(pool,owner,source):undefined)
}

function verifiedToken(owner:string,input:StudyInput,token:FormDataEntryValue|null){
  if(typeof token!=="string"||!/^\d{13}\.[01]\.[a-f0-9]{64}$/.test(token))return null
  const [stamp,flag,mac]=token.split("."),expires=Number(stamp),warn=flag==="1",now=Date.now()
  if(expires<=now||expires>now+ttl)return null
  try{
    return timingSafeEqual(Buffer.from(mac!,"hex"),Buffer.from(sign(owner,input,expires,warn),"hex"))
      ?{warn,expires}:null
  }catch{return null}
}

// Rebind user-supplied answers to a verified, fresh observation of the same
// website without contacting it again. Never extend the original deadline.
// Changing the suggested brand requires explicit acknowledgement.
export function revisePreview(owner:string,input:StudyInput,form:FormData){
  const name=String(form.get("intakeName")??"").normalize().trim()
  const proof=input.website&&name&&name.length<=100&&verifiedToken(owner,{name,website:input.website,notes:""},form.get("intakeToken"))
  if(!proof)return message("ხელახლა გადაამოწმე ვებსაიტის მისამართი. პასუხები შეგიძლია შეინარჩუნო.",409,"confirm")
  const warning=proof.warn||input.name!==name?"კიდევ ერთხელ გადაამოწმე, რომ ეს ვებსაიტი არჩეულ ბრენდს ეკუთვნის.":""
  return Response.json({token:signed(owner,input,warning,proof.expires),warning},{headers})
}

export function validStudyPreview(owner:string,input:StudyInput,form:FormData){
  if(!input.website)return true
  const proof=verifiedToken(owner,input,form.get("preview"))
  return !!proof&&(!proof.warn||form.get("websiteVerified")==="yes")
}
