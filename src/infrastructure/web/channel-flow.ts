import { createHmac, timingSafeEqual } from "node:crypto"
import sharp from "sharp"
import { visualUuid } from "../../application/visuals/input"
import { reservedInstagram, validInstagramName } from "../meta/channel-config"
import { type Pilot, metaOrigin, callbackPath, trialPath, metaPilots } from "../meta/pilot"
import { createFacebook } from "../meta/facebook"
import { facebookReelProvider } from "../meta/facebook-reel"
import type { FBStorage, FBPhoto, FBScope, FBVisual } from "../meta/facebook-types"
import { instagramProvider, InstagramError } from "../meta/instagram"
import { type ChannelStore, type Job } from "../postgres/channel-store"
import { channelAction } from "./channel-actions"
import { movieResponse } from "./reel-video"
import { channelView } from "./channel-view"
import {studioProof, matchesStudioProof, studioDone, studioLogin} from "../meta/studio-meta"

type Deps={
  db:ChannelStore;store:Pick<FBStorage,"connection">;scope:FBScope;pilot:Pilot
  configId:string;sharing:boolean;transport?:typeof fetch
  reels:()=>Promise<{id:string;label:string}[]>;visuals:()=>Promise<FBVisual[]>;asset:(id:string)=>Promise<FBPhoto|null>
}
const messages={
  failed:"მოთხოვნა ვერ შესრულდა. გადაამოწმე კავშირი და მასალა.",
  unavailable:"მონაცემები ვერ მივიღეთ. გადაამოწმე ანგარიშის წვდომა და ჩანაწერის სტატუსი.",
  disabled:"Instagram-ზე მასალის გადაცემა ჯერ არ არის ჩართული. მონახაზი პირადია.",
  connected:"Instagram-ის ანგარიში დადასტურდა. არაფერი გამოქვეყნებულა.",
  verified:"Meta-მ დაადასტურა ამ Facebook-გვერდისა და Instagram-ის ანგარიშის კავშირი.",
  empty:"არჩეულ გვერდს დაკავშირებული პროფესიული Instagram-ანგარიში არ უჩანს. გადაამოწმე არჩევანი და წვდომა Meta-ში.",
  expired:"Instagram-ის ავტორიზაციის ვადა ამოიწურა. განაახლე კავშირი.",
  removed:"Instagram-ის გასაღები ამ ბრენდისთვის წაიშალა. Meta-ში ნებართვა ცალკე გაუქმდება.",
  mismatch:"არჩეული გვერდი ან Instagram-ის ანგარიში ამ ბრენდს არ ემთხვევა. კავშირი არ შეცვლილა.",
  permissions:"Meta-სგან ყველა საჭირო უფლება ვერ მივიღეთ. კავშირი არ შეცვლილა.",
  cancelled:"დაკავშირება შეწყდა. არსებული კავშირი არ შეცვლილა.",
  invalid:"შეამოწმე აღწერა და მასალები. კარუსელისთვის აირჩიე 2–5 განსხვავებული ფოტო.",
  busy:"მოქმედება ვეღარ შესრულდება. გადაამოწმე ბოლო სტატუსი და შესაძლო დუბლიკატი.",
  unknown:"გამოქვეყნება ვერ დავადასტურეთ. გადაამოწმე გვერდი. მასალას ხელახლა არ გავგზავნით.",
  pending:"Meta ამუშავებს მასალას. ცოტა ხანში შეამოწმე სტატუსი.",
  ready:"მასალა მზადაა. ღილაკზე დაჭერამდე ის Instagram-ზე არ გამოქვეყნდება.",
  scheduled:"დრო შენახულია. გადაცემის დაწყებამდე შეგიძლია დაგეგმვის გაუქმება.",
  unscheduled:"დაგეგმვა გაუქმდა. ვიდეო მონახაზში დარჩა.",
  timing:"აირჩიე გამოქვეყნების დრო თბილისის დროით, სულ მცირე ერთი წუთის შემდეგ და მომდევნო 30 დღის განმავლობაში.",
  reviewed:"დაადასტურე, რომ შეამოწმე ვიდეო, ხმა, ტექსტი და გამოქვეყნების უფლება.",
  published:"გამოქვეყნება დადასტურებულია.",measured:"ხელმისაწვდომი შედეგები განახლდა.",
}
function response(body:string|Uint8Array<ArrayBuffer>|null,status:number,mime="text/html; charset=utf-8",location?:string){
  const headers=new Headers({"Content-Type":mime,"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer",
    "X-Robots-Tag":"noindex, nofollow, noarchive","Cross-Origin-Resource-Policy":"same-origin","X-Content-Type-Options":"nosniff",
    "Content-Security-Policy":"default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://www.facebook.com"})
  if(location)headers.set("Location",location)
  return new Response(body,{status,headers})
}
async function readForm(r:Request){
  if(r.headers.get("origin")!==metaOrigin||!/^application\/x-www-form-urlencoded(;|$)/i.test(r.headers.get("content-type")??""))return null
  const reader=r.body?.getReader()
  if(!reader)return null
  let size=0
  const parts:Uint8Array[]=[]
  for(;;){
    const piece=await reader.read()
    if(piece.done)break
    if((size+=piece.value.length)>45000){await reader.cancel();return null}
    parts.push(piece.value)
  }
  const form=new URLSearchParams(Buffer.concat(parts).toString())
  if([...form.keys()].some(k=>k!=="image"&&form.getAll(k).length!==1)||form.getAll("image").length>5)return null
  return form
}

// datetime-local does not include a zone. Explicitly use Georgia local time,
// independent of the browser and server time zones. Reject rolled-over dates.
export function tbilisiSchedule(value:string):Date|null{
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return null
  const instant=new Date(value+":00+04:00")
  if(!Number.isFinite(instant.getTime())||new Date(instant.getTime()+14400000).toISOString().slice(0,16)!==value)return null
  return instant
}

async function makeDraft(deps:Deps,form:URLSearchParams,igId:string|undefined,stories:boolean,pageName:string,expected:string){
  const format=form.get("format")??""
  if(!/^(facebook-reel|instagram-(reel|image|carousel|story|video_story))$/.test(format))return null
  const kind=format.split("-")[1] as Job["kind"]
  const channel=format==="facebook-reel"?"facebook":"instagram"
  const caption=(form.get("caption")??"").replaceAll("\r\n","\n").trim()
  const destination_id=channel==="facebook"?deps.pilot.pageId:igId
  if(!destination_id||[...caption].length>2200||/\p{Cc}/u.test(caption.replace(/[\n\r\t]/g,""))||
     ((kind==="story"||kind==="video_story")&&(!stories||caption)))return null
  const video=kind==="reel"||kind==="video_story"
  const source_reel=form.get("reel")
  const ids=form.getAll("image").filter(Boolean).map(x=>x.toLowerCase())
  if(new Set(ids).size!==ids.length||!ids.every(visualUuid)||
     (video?!visualUuid(source_reel)||ids.length:source_reel!==null||(kind==="carousel"?ids.length<2||ids.length>5:ids.length!==1)))return null
  const images:Buffer[]=[]
  for(const id of ids){
    const file=await deps.asset(id)
    if(!file)return null
    const frame=sharp(file.bytes,{limitInputPixels:20_000_000,failOn:"warning"}).rotate()
    const info=await frame.metadata()
    const height=kind==="story"?1920:kind==="carousel"?1080:Math.max(566,Math.min(1350,Math.round(1080*(info.height??1)/(info.width??1))))
    images.push(await frame.resize(1080,height,{fit:"contain",background:"#fff"}).flatten({background:"#fff"}).jpeg({quality:90}).toBuffer())
  }
  return deps.db.draft({channel,kind,caption,source_reel,destination_id,label:channel==="facebook"?pageName:"@"+expected,images})
}

const choiceCookie="__Host-unda-ig-choice"
const studioCookie="__Host-unda-ig-research"
const cookieValue=(req:Request,name:string)=>{
  const list=req.headers.get("cookie")?.split(";").map(c=>c.trim()).filter(c=>c.startsWith(name+"="))??[]
  return list.length===1?list[0]!.slice(name.length+1):""
}
const cookie=(name:string,value:string,ttl:number)=>name+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="+ttl

export async function channelFlow(request:Request,deps:Deps):Promise<Response>{
  const {scope,db,pilot,configId,transport=fetch}=deps
  const {brandId,ownerId,sessionId}=scope
  const {pathname,searchParams:q}=new URL(request.url)
  const callback=pathname===callbackPath
  if(scope.review||ownerId!==pilot.ownerId||brandId!==pilot.brandId||
    (callback?q.has("brand")||request.method!=="GET":pathname!==trialPath||q.get("panel")!=="channels"||q.get("brand")!==brandId)||
    [...q.keys()].some(k=>q.getAll(k).length!==1))return response(null,404)
  const base=metaOrigin+trialPath+"?panel=channels&brand="+encodeURIComponent(brandId)
  const studioCallback=callback&&matchesStudioProof(cookieValue(request,studioCookie),
    studioProof(scope,pilot.key,"instagram",pilot.pageId,"callback",q.get("state")??""))
  const back=(notice:keyof typeof messages|null,id?:string)=>{
    if(studioCallback){
      const result=studioDone(notice==="connected"||notice==="cancelled"||notice==="mismatch"||
        notice==="permissions"||notice==="expired"||notice==="empty"?notice:"failed")
      result.headers.append("Set-Cookie",cookie(studioCookie,"",0))
      result.headers.append("Set-Cookie",cookie(choiceCookie,"",0))
      return result
    }
    return response(null,303,undefined,base+(notice?"&notice="+notice:"")+(id&&visualUuid(id)?"&id="+id:""))
  }
  const fb=await deps.store.connection(scope)
  if(fb&&(fb.page.id!==pilot.pageId||fb.page.businessId!==pilot.graph.businessId))return response(null,403)
  const expected=pilot.instagram?.username??(pilot.pageId==="1549294398259662"?"unda_pro":"")
  const chooseAccount=pilot.selectable===true&&!pilot.instagram
  const available=(chooseAccount||!!expected)&&/^[1-9]\d{0,31}$/.test(configId)&&!["1493160016340974","1133523323058693","1157543387094052"].includes(configId)
  const {version,appSecret}=pilot.graph
  const instagram=instagramProvider(version,transport,appSecret)
  const login=available?createFacebook({...pilot.graph,configId},transport):null
  const prior=fb?await db.connection():null
  const matching=prior&&prior.account.pageId===pilot.pageId&&prior.account.username.toLowerCase()===expected.toLowerCase()&&
    (!pilot.instagram||prior.account.id===pilot.instagram.id)
  const ig=matching&&available?prior:null
  const stories=!!pilot.instagram?.businessVerified&&ig?.account.accountType==="BUSINESS"
  const csrf=(job?:Job)=>createHmac("sha256",Buffer.from(pilot.key,"base64")).update(JSON.stringify(
    ["channels.v1",ownerId,brandId,sessionId,pilot.pageId,ig?.account.id??"",job?[job.id,job.state,job.destination_id,job.container_id,job.schedule_revision,job.scheduled_at]:null])).digest("base64url")
  const signedChoice=(state:string,name:string)=>createHmac("sha256",Buffer.from(pilot.key,"base64"))
    .update(JSON.stringify(["ig.choice.v1",ownerId,brandId,sessionId,pilot.pageId,state,name])).digest("base64url")
  try{
    if(callback){
      if(!fb||!login||!await db.consume(q.get("state")??"",pilot.pageId))return back("cancelled")
      if(q.has("error")||!q.get("code"))return back("cancelled")
      let selected=expected
      if(chooseAccount){
        // No account can be inferred from the brand or the first OAuth result.
        // The owner's choice is committed before leaving UNDA, then checked
        // against the exact state, active Page and Page-token identity.
        const match=/^([a-zA-Z0-9_.]{1,30}):([\w-]{43})$/.exec(cookieValue(request,choiceCookie))
        if(!match||!validInstagramName(match[1])||
           !timingSafeEqual(Buffer.from(match[2]!),Buffer.from(signedChoice(q.get("state")!,match[1]))))return back("mismatch")
        selected=match[1]
      }
      const userToken=await login.exchange(q.get("code")!)
      const grant=await instagram.grant(userToken,pilot.pageId,selected)
      if(pilot.selectable&&reservedInstagram(metaPilots(),grant.account.id,grant.account.username))return back("mismatch")
      if((prior&&grant.account.id!==prior.account.id)||(pilot.instagram&&grant.account.id!==pilot.instagram.id))return back("mismatch")
      await db.bind(grant.token,{...grant.account,accountType:pilot.instagram?.businessVerified?"BUSINESS":"UNKNOWN"})
      return back("connected")
    }
    if(request.method==="GET"){
      const id=q.get("id")
      const job=id&&visualUuid(id)?await db.get(id):null
      if(q.has("id")&&!job)return response(null,404)
      if(q.has("slot")){
        const slot=q.get("slot")??""
        const media=job&&/^[0-4]$/.test(slot)?await db.file(job.id,Number(slot)):null
        if(media?.mime==="video/mp4")return movieResponse(request,media.bytes)
        return media?response(Uint8Array.from(media.bytes),200,media.mime):response(null,404)
      }
      const notice=q.get("notice")??""
      const target=job?.channel==="instagram"?ig?.account.id:fb?.page.id
      const confirm=job&&((job.scheduled_at&&job.state==="draft")||
        (target===job.destination_id&&(job.channel==="facebook"||deps.sharing)))?csrf(job):""
      const data=job?{jobs:[],reels:[],visuals:[],slots:(await db.files(job.id)).length}:
        {jobs:await db.list(),reels:fb?await deps.reels():[],visuals:ig?await deps.visuals():[],slots:0}
      return response(channelView({brandId,expected,chooseAccount,pageName:fb?.page.name??"",available,connected:!!ig,stories,
        csrf:csrf(),confirm,job,...data,notice:Object.hasOwn(messages,notice)?messages[notice as keyof typeof messages]:
          ig&&!deps.sharing?"შეგიძლია მოამზადო კერძო მონახაზი. Instagram-ზე გაგზავნა ჯერ გამორთულია.":""}),200)
    }
    if(request.method!=="POST")return response(null,405)
    const form=await readForm(request)
    if(!form)return response(null,403)
    const action=form.get("action"),id=form.get("id")??""
    const job=id&&visualUuid(id)?await db.get(id):null
    const token=form.get("csrf")??""
    const studio=action==="studio"
    const confirmation=action==="approve"||action==="publish"||action==="schedule"||action==="unschedule"
    const expectedToken=studio?studioProof(scope,pilot.key,"instagram",pilot.pageId):csrf(confirmation&&job?job:undefined)
    if((confirmation&&!job)||!/^[-\w]{43}$/.test(token)||!timingSafeEqual(Buffer.from(token),Buffer.from(expectedToken)))return response(null,403)
    if(action==="disconnect"){await db.disconnect();return back("removed")}
    if(action==="unschedule"&&job?.source_video&&job.schedule_revision)
      return back(await db.schedule(job.id,job.schedule_revision,null)?"unscheduled":"busy",id)
    if(!fb)return response(null,403)
    if(action==="verify"&&ig){
      await instagram.identity(ig.token,pilot.pageId,expected,ig.account.id)
      return back("verified")
    }
    if((action==="connect"||studio)&&login){
      const selected=(form.get("username")??"").trim().replace(/^@/,"")
      if(chooseAccount&&(!validInstagramName(selected)||reservedInstagram(metaPilots(),"",selected)))return studio?response(null,422):back("mismatch")
      const state=await db.start(pilot.pageId)
      const url=login.loginUrl(state)
      if(new URL(url).origin!=="https://www.facebook.com")return response(null,403)
      const next=studio?studioLogin(url,state):response(null,303,undefined,url)
      if(chooseAccount)next.headers.append("Set-Cookie",cookie(choiceCookie,selected+":"+signedChoice(state,selected),600))
      if(studio)next.headers.append("Set-Cookie",cookie(studioCookie,studioProof(scope,pilot.key,"instagram",pilot.pageId,"callback",state),600))
      return next
    }
    if(action==="draft"){
      const draft=await makeDraft(deps,form,ig?.account.id,stories,fb.page.name,expected)
      return draft?back(null,draft):back("invalid")
    }
    if(!job||!(action==="approve"||action==="refresh"||action==="publish"||action==="schedule"))return response(null,400)
    if(job.scheduled_at&&action!=="refresh")return back("busy",id)
    if(job.source_video&&confirmation&&form.get("reviewed")!=="confirmed")return back("reviewed",id)
    if(job.channel==="instagram"&&["story","video_story"].includes(job.kind)&&!stories)return back("disabled",id)
    if(action==="schedule"){
      if(!job.source_video||!job.schedule_revision||job.state!=="draft"||form.get("permission")!=="publish")return response(null,400)
      if(job.channel==="instagram"&&(!deps.sharing||ig?.account.id!==job.destination_id))return back("disabled",id)
      const at=tbilisiSchedule(form.get("at")??"")
      if(!at||at.getTime()<Date.now()+60_000||at.getTime()>Date.now()+30*86400_000)return back("timing",id)
      return back(await db.schedule(id,job.schedule_revision,at)?"scheduled":"busy",id)
    }
    const result=await channelAction({db,fb,ig,instagram,sharing:deps.sharing,graph:createFacebook(pilot.graph,transport),
      facebook:facebookReelProvider(version,transport,appSecret)},job,action)
    return back(result,id)
  }catch(e){
    if(e instanceof InstagramError&&(e.kind==="permissions"||e.kind==="mismatch"||e.kind==="empty"||e.kind==="expired"))return back(e.kind)
    if(request.method==="GET"&&!callback)return response(null,503)
    return back("unavailable")
  }
}
