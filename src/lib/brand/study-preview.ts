import { createHmac, timingSafeEqual } from "node:crypto"
import { domain, homepageCard, type HomepageCard } from "../preview/website"
import type { StudyInput } from "./initial-study"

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

const headers={"Cache-Control":"private, no-store"}
const message=(text:string,status:number)=>Response.json({message:text},{status,headers})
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
    input.name,input.notes.replace(/\r\n?/g,"\n"),input.topic??"",input.voice??"",expires,warn])).digest("hex")
}

export async function studyPreview(owner:string,input:StudyInput,read=homepageCard):Promise<Response>{
  if(!input.website||!owner)return message("გადაამოწმე ვებსაიტის მისამართი.",400)
  if(active.size>=5||active.has(owner))return message("მიმდინარეობს გადამოწმება. ცოტა ხანში სცადე ხელახლა.",429)
  active.add(owner)
  try{
    const card=await read(input.website)
    if(domain(card.site.url)!==domain(input.website))throw Error("different website")
    const warning=siteWarning(input,card)
    const expires=Date.now()+ttl
    const token=[expires,warning?"1":"0",sign(owner,input,expires,!!warning)].join(".")
    const result:CheckedSite={url:card.site.url,title:card.title,heading:card.site.topics[0]??"",
      description:card.site.description,icon:card.icon,image:card.image,warning,token}
    return Response.json(result,{headers})
  }catch(e){
    if(e instanceof Error&&e.message==="missing signer")return message("გადამოწმება დროებით მიუწვდომელია. სცადე მოგვიანებით.",503)
    return message("ვებსაიტის შინაარსის გადამოწმება ვერ მოვახერხეთ. შეასწორე მისამართი ან წაშალე და მიუთითე ბრენდის სახელი და აღწერა. უფასო კვლევა არ დაგიხარჯავს.",422)
  }finally{active.delete(owner)}
}

export function validStudyPreview(owner:string,input:StudyInput,form:FormData){
  if(!input.website)return true
  const token=form.get("preview")
  if(typeof token!=="string"||!/^\d{13}\.[01]\.[a-f0-9]{64}$/.test(token))return false
  const [stamp,flag,mac]=token.split("."),expires=Number(stamp),warn=flag==="1",now=Date.now()
  if(expires<=now||expires>now+ttl||(warn&&form.get("websiteVerified")!=="yes"))return false
  try{return timingSafeEqual(Buffer.from(mac!,"hex"),Buffer.from(sign(owner,input,expires,warn),"hex"))}
  catch{return false}
}
