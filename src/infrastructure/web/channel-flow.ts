import { createHmac, timingSafeEqual } from "node:crypto"
import type { Pool } from "pg"
import sharp from "sharp"
import { visualUuid } from "../../application/visuals/input"
import { type Pilot, metaOrigin, callbackPath, trialPath } from "../meta/pilot"
import { createFacebook } from "../meta/facebook"
import { facebookReelProvider } from "../meta/facebook-reel"
import type { FBStorage, FBPhoto, FBScope, FBVisual } from "../meta/facebook-types"
import { instagramProvider, InstagramError } from "../meta/instagram"
import { type ChannelStore, type Job } from "../postgres/channel-store"
import { autopilotPanel, changeAutopilot, isManagedJob, pilotMatches } from "../postgres/autopilot-store"
import { isWeek } from "../../application/dashboard/model"
import { channelAction } from "./channel-actions"
import { movieResponse } from "./reel-video"
import { channelView } from "./channel-view"

type Deps={
  db:ChannelStore;store:Pick<FBStorage,"connection">;scope:FBScope;pilot:Pilot
  configId:string;sharing:boolean;transport?:typeof fetch;autopilot?:Pool
  reels:()=>Promise<{id:string;label:string}[]>;visuals:()=>Promise<FBVisual[]>;asset:(id:string)=>Promise<FBPhoto|null>
}
const messages={
  auto_set:"გამოქვეყნების რეჟიმი და შეტყობინებები შენახულია.",
  auto_stop:"ავტომატური გამოქვეყნება შეჩერებულია. რიგში მყოფი პოსტები გაუქმდა.",
  auto_cancel:"პოსტი რიგიდან ამოღებულია.",
  auto_hold:"მხოლოდ ეს პოსტი შევაჩერეთ. გამოქვეყნებამდე შენს დასტურს დაველოდებით.",
  auto_approve:"პოსტი დამტკიცებულია და დაგეგმილ დროს გამოქვეყნდება. დანარჩენი პოსტების განრიგი უცვლელია.",
  auto_ack:"შეტყობინება დახურულია. პოსტს ხელახლა არ გავგზავნით.",
  auto_recheck:"პოსტს ხელახლა შევამოწმებთ. შედეგის სანახავად ერთ წუთში განაახლე გვერდი.",
  auto_week:"სიაში ნაჩვენები პოსტები დაგეგმილია. მოგვიანებით დამატებულ პოსტებს ცალკე დასტური დასჭირდება.",
  auto_check:"ცვლილება ვერ დადასტურდა. გადაამოწმე კავშირი, მიმდინარე რეჟიმი და პოსტების ბოლო სია.",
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

const autoFields={
  auto_set:["mode","confirm","email"],auto_week:["week","confirm"],
  auto_approve:["item","job","confirm"],
  auto_stop:[],auto_cancel:["item"],auto_hold:["item"],auto_ack:["item"],auto_recheck:["item","confirm"],
}
type AutoAction=keyof typeof autoFields
function validAutoForm(action:AutoAction,form:URLSearchParams){
  const fields=["action","csrf","revision",...autoFields[action]]
  if([...form.keys()].some(k=>!fields.includes(k)))return false
  if(action==="auto_stop")return true
  if(action==="auto_cancel"||action==="auto_ack"||action==="auto_hold")return visualUuid(form.get("item"))
  if(form.get("confirm")!=="yes")return false
  if(action==="auto_approve")return visualUuid(form.get("item"))&&visualUuid(form.get("job"))
  if(action==="auto_recheck")return visualUuid(form.get("item"))
  if(action==="auto_week")return isWeek(form.get("week"))
  return ["weekly","auto"].includes(form.get("mode")??"")&&(!form.has("email")||form.get("email")==="yes")
}
function beforeMigration(error:unknown){
  if((error as {code?:string}|null)?.code==="42P01")return null
  throw error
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

export async function channelFlow(request:Request,deps:Deps):Promise<Response>{
  const {scope,db,pilot,configId,transport=fetch}=deps
  const {brandId,ownerId,sessionId}=scope
  const {pathname,searchParams:q}=new URL(request.url)
  const callback=pathname===callbackPath
  if(scope.review||ownerId!==pilot.ownerId||brandId!==pilot.brandId||
    (callback?q.has("brand")||request.method!=="GET":pathname!==trialPath||q.get("panel")!=="channels"||q.get("brand")!==brandId)||
    [...q.keys()].some(k=>q.getAll(k).length!==1))return response(null,404)
  const base=metaOrigin+trialPath+"?panel=channels&brand="+encodeURIComponent(brandId)
  const back=(notice:keyof typeof messages|null,id?:string)=>response(null,303,undefined,
    base+(notice?"&notice="+notice:"")+(id&&visualUuid(id)?"&id="+id:"")+(notice?.startsWith("auto_")?"#autopilot":""))
  const fb=await deps.store.connection(scope)
  if(fb&&(fb.page.id!==pilot.pageId||fb.page.businessId!==pilot.graph.businessId))return response(null,403)
  const expected=pilot.instagram?.username??(pilot.pageId==="1549294398259662"?"unda_pro":"")
  const available=!!expected&&/^[1-9]\d{0,31}$/.test(configId)&&!["1493160016340974","1133523323058693","1157543387094052"].includes(configId)
  const {version,appSecret}=pilot.graph
  const instagram=instagramProvider(version,transport,appSecret)
  const login=available?createFacebook({...pilot.graph,configId},transport):null
  const prior=fb?await db.connection():null
  const matching=prior&&prior.account.pageId===pilot.pageId&&prior.account.username.toLowerCase()===expected.toLowerCase()&&
    (!pilot.instagram||prior.account.id===pilot.instagram.id)
  const ig=matching&&available?prior:null
  const stories=!!pilot.instagram?.businessVerified&&ig?.account.accountType==="BUSINESS"
  const csrf=(job?:Job)=>createHmac("sha256",Buffer.from(pilot.key,"base64")).update(JSON.stringify(
    ["channels.v1",ownerId,brandId,sessionId,pilot.pageId,ig?.account.id??"",job?[job.id,job.state,job.destination_id,job.container_id]:null])).digest("base64url")
  const autoDb=deps.autopilot&&pilotMatches(pilot)&&sessionId?deps.autopilot:null
  // An approval is issued only from the preview of this exact item and job.
  const autoToken=(revision:string,approval?:[string,string])=>createHmac("sha256",Buffer.from(pilot.key,"base64")).update(JSON.stringify(
    ["channels.auto.v1",ownerId,brandId,sessionId,pilot.pageId,ig?.account.id??"",revision,...(approval??[])])).digest("base64url")
  const managed=async(job:Job)=>!!autoDb&&job.channel==="instagram"&&!!await isManagedJob(autoDb,pilot,job.id).catch(beforeMigration)
  const readPanel=async()=>{
    const panel=autoDb?await autopilotPanel(autoDb,pilot).catch(beforeMigration):null
    return panel?{...panel,online:panel.online&&deps.sharing&&!!ig}:null
  }
  try{
    if(callback){
      if(!fb||!login||!await db.consume(q.get("state")??"",pilot.pageId))return back("cancelled")
      if(q.has("error")||!q.get("code"))return back("cancelled")
      const userToken=await login.exchange(q.get("code")!)
      const grant=await instagram.grant(userToken,pilot.pageId,expected)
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
      const locked=job?await managed(job):false
      const panel=!job||(locked&&job.state==="draft")?await readPanel():null
      const held=panel?.online&&panel.mode!=="manual"&&job&&job.destination_id===target&&
        (job.kind==="image"||job.kind==="carousel")&&panel.items.find(i=>i.jobId===job.id&&i.state==="held"&&i.canApprove)
      const approvalCsrf=job&&held&&held.approvalRevision?autoToken(held.approvalRevision,[held.id,job.id]):""
      const confirm=job&&!locked&&target===job.destination_id&&(job.channel==="facebook"||deps.sharing)?csrf(job):""
      const data=job?{jobs:[],reels:[],visuals:[],slots:(await db.files(job.id)).length}:
        {jobs:await db.list(),reels:fb?await deps.reels():[],visuals:ig?await deps.visuals():[],slots:0}
      const autoNotice=notice.startsWith("auto_")
      const message=Object.hasOwn(messages,notice)?messages[notice as keyof typeof messages]:""
      return response(channelView({brandId,expected,pageName:fb?.page.name??"",available,connected:!!ig,stories,
        managed:locked,...(panel?{autopilot:{panel,csrf:autoToken(panel.revision),approvalCsrf,notice:autoNotice?message:""}}:{}),
        csrf:csrf(),confirm,job,...data,notice:autoNotice?"":message||
          (ig&&!deps.sharing?"შეგიძლია მოამზადო კერძო მონახაზი. Instagram-ზე გაგზავნა ჯერ გამორთულია.":"")}),200)
    }
    if(request.method!=="POST")return response(null,405)
    const form=await readForm(request)
    if(!form)return response(null,403)
    const action=form.get("action"),id=form.get("id")??""
    const token=form.get("csrf")??""
    if(action?.startsWith("auto_")){
      const revision=form.get("revision")
      const approval:[string,string]|undefined=action==="auto_approve"?[form.get("item")??"",form.get("job")??""]:undefined
      if(!autoDb||!Object.hasOwn(autoFields,action)||!revision||!/^[-\w]{43}$/.test(token)||
        !timingSafeEqual(Buffer.from(token),Buffer.from(autoToken(revision,approval))))return response(null,403)
      const command=action as AutoAction
      if(!validAutoForm(command,form))return response(null,400)
      // A genuine stop remains valid if a post changed since the page loaded.
      if(command!=="auto_stop"){
        const panel=await readPanel()
        if(!panel)return back("auto_check")
        if(approval){
          if(!panel.online||panel.mode==="manual"||!panel.items.some(i=>i.state==="held"&&i.canApprove&&
            i.id===approval[0]&&i.jobId===approval[1]&&i.approvalRevision===revision))return back("auto_check")
        }else if(panel.revision!==revision||(!panel.online&&(command==="auto_set"||command==="auto_week"||command==="auto_recheck"))||
          (command==="auto_week"&&panel.mode!=="weekly"))return back("auto_check")
      }
      return back(await changeAutopilot(autoDb,pilot,scope,form)?command:"auto_check")
    }
    const job=id&&visualUuid(id)?await db.get(id):null
    const confirmation=action==="approve"||action==="publish"
    if((confirmation&&!job)||!/^[-\w]{43}$/.test(token)||!timingSafeEqual(Buffer.from(token),Buffer.from(csrf(confirmation&&job?job:undefined))))return response(null,403)
    if(action==="disconnect"){await db.disconnect();return back("removed")}
    if(!fb)return response(null,403)
    if(action==="verify"&&ig){
      await instagram.identity(ig.token,pilot.pageId,expected,ig.account.id)
      return back("verified")
    }
    if(action==="connect"&&login){
      const url=login.loginUrl(await db.start(pilot.pageId))
      if(new URL(url).origin!=="https://www.facebook.com")return response(null,403)
      return response(null,303,undefined,url)
    }
    if(action==="draft"){
      const draft=await makeDraft(deps,form,ig?.account.id,stories,fb.page.name,expected)
      return draft?back(null,draft):back("invalid")
    }
    if(!job||!(action==="approve"||action==="refresh"||action==="publish"))return response(null,400)
    if((job.state!=="published"||action!=="refresh")&&await managed(job))return response(null,403)
    if(job.channel==="instagram"&&["story","video_story"].includes(job.kind)&&!stories)return back("disabled",id)
    const result=await channelAction({db,fb,ig,instagram,sharing:deps.sharing,graph:createFacebook(pilot.graph,transport),
      facebook:facebookReelProvider(version,transport,appSecret)},job,action)
    return back(result,id)
  }catch(e){
    if(e instanceof InstagramError&&(e.kind==="permissions"||e.kind==="mismatch"||e.kind==="empty"||e.kind==="expired"))return back(e.kind)
    if(request.method==="GET"&&!callback)return response(null,503)
    return back("unavailable")
  }
}
