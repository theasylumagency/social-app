import { createHmac, timingSafeEqual } from "node:crypto"
import sharp from "sharp"
import { type createFacebook, FacebookError, type FacebookScope, type FacebookPage, scheduleSeconds, undaLink } from "../meta/facebook"
import type { FBStorage, FBScope, FBScreen, FBPhoto, FBConnection, FBPost, FBVisual, FBDraftOptions } from "../meta/facebook-types"
import { callbackPath, metaOrigin, trialPath } from "../meta/pilot"
import { facebookHtml } from "./facebook-view"
import {studioProof, studioLogin, studioDone, type StudioOutcome} from "../meta/studio-meta"

type Deps = {
  scope:FBScope; assets:FacebookScope; store:FBStorage; graph:ReturnType<typeof createFacebook>
  allowCards?:boolean; brandName?:string; brandRoute?:string; excluded?:{businessId:string;pageId:string}[]
  key:string; canPublish:boolean; seed?:()=>Promise<string>
  visuals?:()=>Promise<FBVisual[]>; asset?:(id:string)=>Promise<FBPhoto|null>
}
const routeCookie="__Host-unda-fb-route", choiceCookie="__Host-unda-fb-choice"
const cookie=(name:string,value:string,ttl:number)=>name+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="+ttl
function readCookie(request:Request,name:string){
  const matches=request.headers.get("cookie")?.split(";").map(s=>s.trim()).filter(s=>s.startsWith(name+"="))??[]
  return matches.length===1?matches[0]!.slice(name.length+1):""
}
export const fbReviewerCallback=(r:Request)=>readCookie(r,routeCookie)==="review"

function response(body:string|ArrayBuffer|null,status:number,contentType="text/html; charset=utf-8",location?:string){
  const headers=new Headers({
    "Content-Type":contentType,"Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow",
    "Referrer-Policy":location?"no-referrer":"same-origin",
    "Cross-Origin-Resource-Policy":"same-origin",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  })
  if(location)headers.set("Location",metaOrigin+location)
  return new Response(body,{status,headers})
}
async function readForm(r:Request,review:boolean){
  const type=r.headers.get("content-type")??""
  if(!/^(multipart\/form-data|application\/x-www-form-urlencoded)(?:;|$)/i.test(type))return null
  const max=type.startsWith("multipart")?(review?4:12)*1_048_576:90_000
  const reader=r.body?.getReader()
  if(!reader||Number(r.headers.get("content-length"))>max)return null
  const chunks:Uint8Array[]=[]
  let size=0
  for(;;){
    const item=await reader.read()
    if(item.done)break
    size+=item.value.byteLength
    if(size>max){await reader.cancel();return null}
    chunks.push(item.value)
  }
  const form=await new Response(Buffer.concat(chunks),{headers:{"Content-Type":type}}).formData()
  if([...form.keys()].some(k=>form.getAll(k).length!==1))return null
  return form
}
// Make the exact bitmap we will send before asking for approval. In particular,
// never crop a product (or its label) to fill a vertical canvas.
async function storyFrame(pipeline:ReturnType<typeof sharp>){
  const width=1080,height=1920
  const front=await pipeline.resize(width,height,{fit:"inside"}).flatten({background:"#fff"})
    .png().toBuffer({resolveWithObject:true})
  let frame=sharp(front.data)
  if(front.info.width!==width||front.info.height!==height){
    frame=frame.resize(width,height,{fit:"cover"}).blur(36).modulate({brightness:0.60})
      .composite([{input:front.data,gravity:"centre"}])
  }
  return frame.jpeg({quality:90}).toBuffer()
}
async function sanitizePhoto(file:File,square=false,story=false):Promise<FBPhoto>{
  if(file.size>4_000_000||!["image/jpeg","image/png","image/webp"].includes(file.type))throw new Error("Photo")
  const pipeline=sharp(Buffer.from(await file.arrayBuffer()),{limitInputPixels:20_000_000,failOn:"warning"})
  const info=await pipeline.metadata()
  if(file.type!=="image/"+info.format||(info.pages??1)!==1)throw new Error("Photo")
  pipeline.rotate()
  if(!story){
    if(square)pipeline.resize(1080,1080,{fit:"cover"})
    else pipeline.resize(2048,2048,{fit:"inside",withoutEnlargement:true})
  }
  const bytes=await (story?storyFrame(pipeline):pipeline.flatten({background:"#ffffff"}).jpeg({quality:87}).toBuffer())
  if(bytes.length>4_000_000)throw new Error("Photo")
  return {bytes,mime:"image/jpeg"}
}
function scheduledTime(local:string){
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local))throw Error("Date")
  const date=new Date(local+":00+04:00")
  if(new Date(date.getTime()+14_400_000).toISOString().slice(0,16)!==local)throw Error("Date")
  scheduleSeconds(date.toISOString())
  return date.toISOString()
}
const equal=(a:string,b:string)=>a.length===b.length&&/^[\w-]{43}$/.test(a)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const kind=(error:unknown)=>error instanceof FacebookError?error.kind:"internal"

export async function facebookFlow(request:Request,deps:Deps):Promise<Response>{
  const {scope,store,graph,assets,key,canPublish,brandRoute}=deps
  const {review}=scope, path=review?"/api/meta/review":trialPath
  const formats=!review&&canPublish
  // Carousel cards currently require a verified link on unda.pro.
  const undaCards=!review&&!brandRoute&&deps.allowCards!==false&&!assets.choosing
  const gallery=async()=>formats&&deps.visuals?await deps.visuals():[]
  const {pathname,searchParams:q}=new URL(request.url)
  const callback=pathname===callbackPath
  const route=readCookie(request,routeCookie)
  const fromStudio=(step:"callback"|"select",value:string)=>!review&&!!value&&equal(route,studioProof(scope,key,"facebook",assets.pageId,step,value))
  // OAuth state and page selection are both single use and server-bound.
  // A return marker can only change the final destination for that exact flow.
  let studio=callback&&fromStudio("callback",q.get("state")??"")
  function finish(outcome:StudioOutcome){
    const result=studioDone(outcome)
    result.headers.append("Set-Cookie",cookie(routeCookie,"",0))
    result.headers.append("Set-Cookie",cookie(choiceCookie,"",0))
    return result
  }
  if(review!==assets.review||(!callback&&pathname!==path))return response(null,404)
  // The server chooses scope from the allowlist (or the stored OAuth state).
  // Never allow a query parameter to change that selection.
  if(brandRoute!==undefined&&(review||!brandRoute||brandRoute!==scope.brandId))return response(null,404)
  if(callback||brandRoute===undefined){
    if(q.has("brand"))return response(null,400)
  }else{
    if(q.getAll("brand").length!==1||q.get("brand")!==brandRoute)return response(null,400)
    q.delete("brand")
  }
  const t=(ka:string,en:string)=>review?en:ka
  const csrf=(...purpose:string[])=>createHmac("sha256",Buffer.from(key,"base64"))
    .update(JSON.stringify(["fb.form.v1",scope.sessionId,scope.ownerId,scope.brandId,review,...purpose])).digest("base64url")
  const redirect=(suffix="")=>response(null,303,undefined,path+suffix+
    (brandRoute?(suffix?"&":"?")+"brand="+encodeURIComponent(brandRoute):""))
  const choosing=assets.choosing===true
  if(choosing&&(review||!canPublish||assets.businessId||assets.pageId||!Array.isArray(deps.excluded)))return response(null,403)
  const proof=(key:string,p:FacebookPage)=>csrf("page",key,p.businessId,p.businessName,p.id,p.name)
  const allowed=(p:FacebookPage)=>choosing?!deps.excluded!.some(asset=>asset.pageId===p.id):
    review?p.businessId!==assets.businessId&&p.id!==assets.pageId&&
    !deps.excluded?.some(asset=>p.businessId===asset.businessId||p.id===asset.pageId):
    p.businessId===assets.businessId&&p.id===assets.pageId
  const postsForScope=async()=>(await store.list(scope)).filter(post=>allowed(post.page))
  const notices:Record<string,string>={
    renewed:t("კავშირი განახლდა. პოსტები და მონახაზები შენარჩუნებულია.","Access renewed. Your posts and drafts are unchanged."),
    cancelled:t("დაკავშირება გააუქმე.","Connection cancelled."),
    expired:t("დაკავშირების დრო ამოიწურა. სცადე თავიდან.","The connection request expired. Please start again."),
    failed:t("Facebook-მა წვდომა არ მოგვცა. თავიდან სცადე.","Facebook did not grant access. Please start again."),
    limited:t("გვერდი დაკავშირებულია. ნახვების მონაცემებისთვის წვდომა შეზღუდულია.","Connected with limited access to insights."),
    disconnected:t("პირდაპირი კავშირი გათიშულია.","Direct connection removed."),
    published:t("პოსტი გამოქვეყნდა.","Post published."),
    ...(!review?{
      storyChecked:"Story-ის სტატუსი გადავამოწმეთ.",
      storyPublished:"ფოტო Story გამოქვეყნდა. Facebook-ზე ის 24 საათით გამოჩნდება.",
      storyDelayed:"ფოტო Story გამოქვეყნდა. Facebook-ს სტატისტიკა ჯერ არ მოუწოდებია.",
      storyRejected:"ფოტო Story ვერ გამოქვეყნდა. შეამოწმე გვერდი და მისი ნებართვები.",
      storyUncertain:"Story-ის გამოქვეყნება ვერ დავადასტურეთ. შეამოწმე Facebook-ზე. მეორედ არ გაგვიგზავნია.",
      scheduled:"Facebook-მა გამოქვეყნების მოთხოვნა მიიღო. გადაამოწმე დაგეგმილი დრო.",
      pending:"Facebook-ზე პოსტი ჯერ დაგეგმილია. გამოქვეყნების შემდეგ განაახლე შედეგები.",
      checktime:"Facebook-ზე მითითებული დრო ვერ დავადასტურეთ. გადაამოწმე პოსტი Meta Business Suite-ში. ხელახლა არ გაგვიგზავნია.",
    }:{}),
    delayed:t("პოსტი გამოქვეყნდა. შედეგები მოგვიანებით განაახლე.","Post published. Refresh results later."),
    refreshed:t("შედეგები განახლდა.","Results refreshed."),
    uncertain:t("გამოქვეყნება ვერ დავადასტურეთ. გადაამოწმე გვერდი Facebook-ზე. განმეორებით არ გაგვიგზავნია.","Publication unconfirmed. Check your Facebook Page. We did not resend."),
    rejected:t("პოსტი არ გამოქვეყნდა. გადაამოწმე გვერდის უფლებები.","Post was not published. Check your Page permissions."),
    duplicate:t("ახალი მოთხოვნა არ გაგვიგზავნია. მსგავსი პოსტი უკვე გაგზავნილია ან დამუშავების პროცესშია.","Nothing was sent again. Check the previously submitted post."),
    reauthorize:t("Facebook-ზე წვდომა დასრულდა. ხელახლა დააკავშირე გვერდი.","Access expired. Please reconnect your Facebook Page."),
  }
  let page:FacebookPage|null=null
  function render(tab:FBScreen["tab"],extra:Partial<FBScreen>={},status=200){
    const notice=q.get("notice")??""
    return response(facebookHtml({review,path,tab,csrf:csrf(),page,posts:[],canPublish,...(!review&&deps.brandName?{brandName:deps.brandName}:{}),...(brandRoute?{brandRoute}:{}),
      ...(Object.hasOwn(notices,notice)
        ? (notice==="storyRejected"||notice==="storyUncertain")?{error:notices[notice]!}:{notice:notices[notice]!}
        :{}),...extra},studio,undaCards),status)
  }
  const problem=(error:string,status=400)=>render("connections",{error},status)
  const stale=()=>studio?finish("expired"):problem(t("ეს მოქმედება აღარ არის ხელმისაწვდომი. თავიდან გახსენი გვერდი.","This action is no longer available. Reload the page."),409)
  let stage="entry"
  const report=(e:unknown)=>console.warn("UNDA_FACEBOOK",stage,kind(e))
  const timeError="აირჩიე თბილისის დრო მომდევნო 10 წუთიდან 30 დღემდე. თუ დადასტურებას დრო სჭირდება, დატოვე მინიმუმ 15 წუთი."
  async function checkDraft(c:FBConnection,post:FBPost){
    if(post.scheduledAt)try{scheduleSeconds(post.scheduledAt)}catch{return timeError}
    if(post.cards){
      stage="links"
      try {
        if(!await graph.verifyLinks(c.token,c.page,post.cards.map(card=>card.link)))
          return "Facebook-მა ბმულების სურათისა და სათაურის შეცვლის უფლება არ დაადასტურა. შეამოწმე დომენის კავშირი გვერდთან. პოსტი არ გაგზავნილა."
      }catch(e){
        report(e)
        return "Facebook-ზე ბმულების შემოწმება ვერ დასრულდა. პოსტი არ გაგზავნილა. მოგვიანებით განაახლე წინასწარი ნახვა."
      }
    }
  }
  async function measure(c:FBConnection,id:string,postId:string,story=false){
    stage="metrics"
    const result=await graph.results(c.token,c.page,postId,true,story)
    await store.measured(scope,id,result)
  }
  try {
    if([...q.keys()].some(k=>q.getAll(k).length!==1))return response(null,400)
    if(callback){
      if(request.method!=="GET")return response(null,405)
      stage="callback"
      const state=q.get("state")??""
      if(!/^fb_[\w-]{40}$/.test(state)||(!studio&&route!==(review?"review":"owner"))||
         !await store.consume(scope,state))return studio?finish("expired"):redirect("?notice=expired")
      if(studio&&q.has("error"))return finish(q.get("error")==="access_denied"?"cancelled":"failed")
      if(q.has("error"))return redirect(q.get("error")==="access_denied"?"?notice=cancelled":"?notice=failed")
      stage="exchange"
      const token=await graph.exchange(q.get("code")??"")
      stage="choice"
      const choice=await store.select(scope,token)
      const next=redirect("?tab=select")
      next.headers.set("Set-Cookie",cookie(choiceCookie,choice,300))
      if(studio)next.headers.append("Set-Cookie",cookie(routeCookie,studioProof(scope,key,"facebook",assets.pageId,"select",choice),300))
      return next
    }
    if(request.method==="POST"&&request.headers.get("origin")!==metaOrigin)return response(null,403)
    if(request.method!=="GET"&&request.method!=="POST")return response(null,405)
    stage="connection"
    const c=await store.connection(scope)
    if(c&&(choosing||!allowed(c.page)))return response(null,403)
    if(choosing&&request.method==="GET"&&q.get("tab")!=="select")return render("connections")
    page=c?.page??null
    if(request.method==="GET"){
      if(q.has("card")){
        if(!undaCards||q.size!==1||!/^[\w-]{43}$/.test(q.get("card")!))return response(null,404)
        const card=await store.cardPhoto(scope,q.get("card")!)
        return card?response(Uint8Array.from(card.bytes).buffer,200,card.mime):response(null,404)
      }
      if(q.has("photo")){
        const post=await store.post(scope,q.get("photo")!)
        if(!post||!allowed(post.page))return response(null,404)
        const photo=await store.photo(scope,q.get("photo")!)
        return photo?response(Uint8Array.from(photo.bytes).buffer,200,photo.mime):response(null,404)
      }
      const tab=q.get("tab")
      if(tab==="select"){
        stage="discover"
        const choice=readCookie(request,choiceCookie)
        studio=fromStudio("select",choice)
        const token=choice&&await store.peek(scope,choice)
        if(!token)return studio?finish("expired"):redirect("?notice=expired")
        const data=await graph.discoverWithPermissions(token,assets)
        const pages=data.pages.filter(p=>allowed(p)&&(!page||(page.id===p.id&&page.businessId===p.businessId)))
        if(choosing&&data.pages.length&&!pages.length){
          if(studio)return finish("occupied")
          return problem("ხელმისაწვდომი გვერდები უკვე დაკავშირებულია. სხვა ბრენდზე გადასატანად ჯერ გათიშე სასურველი გვერდი იმ ბრენდის კავშირებიდან.",409)
        }
        if(!pages.length)throw new FacebookError("empty")
        return render("select",{pages,key:choice,...(choosing?{pageProof:(p:FacebookPage)=>proof(choice,p)}:{})})
      }
      if(tab==="posts"||tab==="results"){
        const posts=await postsForScope()
        if(!undaCards&&q.get("format")==="carousel")return response(null,404)
        const carousel=formats&&q.get("format")==="carousel"
        const story=formats&&q.get("format")==="story"
        const seed=tab==="posts"&&page&&!carousel&&!story&&deps.seed?await deps.seed():""
        const normalized=(value:string)=>value.replace(/\r\n?/g,"\n").trim()
        const used=!review&&posts.some(p=>normalized(p.message)===normalized(seed))
        return render(tab,{posts,carousel,story,...(seed&&!used?{seed}:{}),...(tab==="posts"&&page?{visuals:await gallery()}:{})})
      }
      if(tab==="preview"||tab==="edit"){
        const post=await store.post(scope,q.get("id")??"")
        if(!post||!allowed(post.page)||(review&&post.story)||(!undaCards&&post.cards))return stale()
        const preview=tab==="preview"&&post.status==="draft"
        const error=preview&&c&&formats?await checkDraft(c,post):undefined
        return render(tab,{post,story:!!post.story,...(error?{error}:{}),...(tab==="edit"?{visuals:await gallery(),carousel:!!post.cards}:{}),
          csrf:preview&&!error?csrf("publish",post.id,post.page.id):csrf()})
      }
      if(tab==="disconnect"&&page)return render(tab,{csrf:csrf("disconnect",page.id)})
      return render("connections")
    }

    if(q.size)return response(null,400)
    const form=await readForm(request,review).catch(()=>null)
    if(!form)return response(null,400)
    const field=(k:string)=>{const value=form.get(k);return typeof value==="string"?value:""}
    const action=field("action"),id=field("id"),pageId=field("pageId")
    if(action==="studio"||action==="connections"){
      // Both entry points open Meta immediately. Only research returns to the study.
      const cabinet=action==="connections"
      if(review||!canPublish||(cabinet&&(page||[...form.keys()].some(k=>k!=="action"&&k!=="csrf")))||
        !equal(field("csrf"),studioProof(scope,key,"facebook",assets.pageId,cabinet?"connections":"start")))return response(null,403)
      stage="start"
      const state=await store.start(scope)
      const result=studioLogin(graph.loginUrl(state),state)
      result.headers.set("Set-Cookie",cookie(routeCookie,cabinet?"owner":studioProof(scope,key,"facebook",assets.pageId,"callback",state),600))
      return result
    }
    const expected=action==="publish"?csrf("publish",id,pageId):action==="disconnect"?csrf("disconnect",pageId):csrf()
    if(!equal(field("csrf"),expected))return response(null,403)
    if(action==="start"){
      stage="start"
      const state=await store.start(scope)
      const result=render("login",{loginUrl:graph.loginUrl(state)})
      result.headers.set("Set-Cookie",cookie(routeCookie,review?"review":"owner",600))
      return result
    }
    if(action==="select"||action==="cancel"){
      stage="select"
      const choice=field("key")
      if(!choice||choice!==readCookie(request,choiceCookie))return stale()
      studio=fromStudio("select",choice)
      const token=await store.take(scope,choice)
      if(!token)return studio?finish("expired"):redirect("?notice=expired")
      let suffix="?notice=cancelled"
      if(action==="select"){
        stage="confirm"
        const selected=(await graph.discover(token,assets)).find(p=>p.id===pageId&&allowed(p))
        if(!selected||(page&&(page.id!==selected.id||page.businessId!==selected.businessId)))return stale()
        if(choosing&&!equal(field("pageProof"),proof(choice,selected)))return stale()
        stage="connect"
        const binding=await graph.connect(token,selected,assets)
        if(!allowed(binding.page)||binding.page.id!==pageId||binding.page.businessId!==selected.businessId)return stale()
        stage="bind"
        await store.bind(scope,{page:binding.page,token:binding.token})
        if(studio)return finish(binding.readInsights?"connected":"limited")
        suffix=binding.readInsights?(page?"?notice=renewed":""):"?notice=limited"
      }
      if(studio)return finish("cancelled")
      const next=redirect(suffix)
      next.headers.set("Set-Cookie",cookie(choiceCookie,"",0))
      return next
    }
    if(!c||!page)return stale()
    if(action==="disconnect"&&pageId===page.id){
      return await store.disconnect(scope,page.id)?redirect("?notice=disconnected"):stale()
    }
    if(action==="draft"){
      stage="draft"
      const message=field("message").replace(/\r\n?/g,"\n").trim()
      const carousel=field("format")==="carousel"
      const story=field("format")==="story"
      if((story&&!formats)||(!review&&!undaCards&&carousel))return response(null,403)
      const when=field("schedule")
      const invalid=async(error:string,status=400)=>render("posts",{seed:message,error,when,carousel,story,visuals:await gallery()},status)
      if(!story&&(!message||message.includes("\0")||Array.from(message).length>5000))
        return invalid(t("ჩაწერე პოსტის ტექსტი 5 000 სიმბოლოს ფარგლებში.","Enter a post of up to 5,000 characters."))
      if(story&&(form.has("message")||form.has("schedule")||form.has("confirmStory")))
        return invalid("ფოტო Story-ისთვის აირჩიე მხოლოდ ერთი სურათი. გამოქვეყნების დროს ვერ დაგეგმავ.")
      let photo:FBPhoto|null=null
      const options:FBDraftOptions=story?{story:true}:{}
      const selected=new Set<string>()
      const photoError=t("აირჩიე ერთი შენახული გამოსახულება ან ატვირთე JPG, PNG ან WebP, მაქსიმუმ 4 მბ და 20 მეგაპიქსელი.","Choose a valid JPG, PNG or WebP up to 4 MB and 20 megapixels.")
      if((!formats&&(carousel||when||field("asset")))||(form.has("format")&&!carousel&&!story)||
        (form.has("schedule")&&typeof form.get("schedule")!=="string")||
        [...form.keys()].some(k=>/^(title|link|photo|asset)\d/.test(k)&&(!carousel||!/^(title|link|photo|asset)[1-5]$/.test(k))))
        return invalid(photoError)
      if(when)try{options.scheduledAt=scheduledTime(when)}catch{return invalid(timeError)}
      const source=field("sourceId")?await store.post(scope,field("sourceId")):null
      if(field("sourceId")&&(!source||source.page.id!==page.id||source.page.businessId!==page.businessId||
        source.status!=="draft"||!!source.cards!==carousel||!!source.story!==story))return stale()
      const media=async(suffix:string)=>{
        const asset=form.get("asset"+suffix),upload=form.get("photo"+suffix)
        if(typeof upload==="string"||asset&&typeof asset!=="string"||upload?.name&&!upload.size)throw Error("Upload")
        if(asset){
          if(!formats||!deps.asset||upload?.size||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(asset))throw Error("Asset")
          const item=await deps.asset(asset)
          if(!item)throw Error("Asset")
          const image=await sanitizePhoto(new File([Uint8Array.from(item.bytes)],"visual",{type:item.mime}),!!suffix,story)
          selected.add(asset.toLowerCase())
          return image
        }
        return upload?.size?sanitizePhoto(upload,!!suffix,story):null
      }
      if(carousel){
        if(form.has("photo")||field("asset")||field("keepPhoto"))return invalid(photoError)
        options.cards=[]
        for(let i=1;i<=5;i++){
          const title=field("title"+i).trim(),link=field("link"+i).trim()
          const saved=source?.cards?.[i-1]
          let image:FBPhoto|null
          try{image=await media(String(i))}catch{return invalid("ბარათი "+i+" · "+photoError)}
          if(!title&&!link&&!image&&!saved&&i>2)continue
          if(!image&&saved)image=await store.cardPhoto(scope,saved.image)
          if(!title||[...title].length>70||/\p{Cc}/u.test(title)||!undaLink(link)||!image||options.cards.length!==i-1)
            return invalid("შეამოწმე ბარათი "+i+". შეავსე ზედიზედ 2–5 ბარათი. საჭიროა სათაური, ფოტო და https://unda.pro/ ბმული.")
          options.cards.push({title,link,photo:image})
        }
      }else{
        try{photo=await media("")}catch{return invalid(photoError)}
        if(!photo&&field("keepPhoto")==="1"){
          if(!source?.photo)return stale()
          photo=await store.photo(scope,source.id)
          if(!photo)return stale()
        }
        if(story&&!photo)return invalid("Story-ისთვის აირჩიე ფოტო ბიბლიოთეკიდან ან ატვირთე სურათი.")
      }
      try{
        if(selected.size)options.visualIds=[...selected]
        const saved=await store.draft(scope,page.id,message,photo,options)
        return redirect("?tab=preview&id="+encodeURIComponent(saved.id))
      }catch(e){
        if(e instanceof Error&&e.message==="Facebook draft rate limited")
          return invalid(t("ამ საათში 25 მონახაზი შეინახე. მოგვიანებით სცადე.","25 drafts saved this hour. Please try again later."),429)
        throw e
      }
    }
    if(action!=="publish"&&action!=="refresh")return response(null,400)
    const post=await store.post(scope,id)
    if(!post||post.page.id!==page.id||post.page.businessId!==page.businessId||(review&&post.story))return stale()
    if(action==="refresh"){
      if(!post.postId)return stale()
      if(!review&&post.status==="scheduled"&&post.scheduledAt){
        stage="metrics"
        const actual=await graph.scheduledStatus(c.token,page,post.postId)
        if(!actual.published)
          return redirect("?tab=results&notice="+(actual.scheduledAt===post.scheduledAt?"pending":"checktime"))
        if(!await store.confirmPublished(scope,id,post.postId))return stale()
      }else if(post.status!=="published")return stale()
      await measure(c,id,post.postId,post.story)
      return redirect("?tab=results&notice="+(post.story?"storyChecked":"refreshed"))
    }
    if(!canPublish||pageId!==page.id)return response(null,403)
    if(post.status!=="draft")return stale()
    if(post.story){
      if(!formats||!post.photo||post.message!==""||post.cards||post.scheduledAt||
        field("confirmStory")!=="1"||[...form.keys()].some(k=>!["action","id","csrf","pageId","confirmStory"].includes(k)))
        return response(null,403)
    }else if(form.has("confirmStory")||form.has("format"))return response(null,403)
    if((!undaCards&&post.cards)||(review&&post.scheduledAt))return response(null,403)
    const error=await checkDraft(c,post)
    if(error)return render("preview",{post,error},409)
    const photo=post.photo?await store.photo(scope,id):null
    if(post.photo&&!photo)return stale()
    stage="claim"
    if(!await store.claim(scope,id,page.id))return redirect("?tab=results&notice=duplicate")
    stage="publish"
    let postId:string
    try{
      postId=await graph.publish(c.token,page,post.message,photo??undefined,{
        ...(post.story?{story:true}:{}),
        ...(post.cards?{cards:post.cards.map(card=>({title:card.title,link:card.link,picture:metaOrigin+"/api/meta/media/"+card.image}))}:{}),
        ...(post.scheduledAt?{scheduledAt:post.scheduledAt}:{})
      })
    }catch(e){
      report(e)
      const uncertain=!(e instanceof FacebookError)||e.kind==="unknown"
      await store.finish(scope,id,uncertain?"unknown":"rejected",null).catch(report)
      if(kind(e)==="expired"){
        await store.disconnect(scope,page.id)
        return redirect("?notice=reauthorize")
      }
      if(post.story)return redirect(uncertain?"?tab=results&notice=storyUncertain":"?tab=posts&format=story&notice=storyRejected")
      return redirect(uncertain?"?tab=results&notice=uncertain":"?tab=posts&notice=rejected")
    }
    stage="receipt"
    try{await store.finish(scope,id,post.scheduledAt?"scheduled":"published",postId)}catch(e){
      report(e)
      return redirect("?tab=results&notice="+(post.story?"storyUncertain":"uncertain"))
    }
    if(post.scheduledAt)return redirect("?tab=results&notice=scheduled")
    try{await measure(c,id,postId,post.story)}catch(e){
      report(e)
      return redirect("?tab=results&notice="+(post.story?"storyDelayed":"delayed"))
    }
    return redirect("?tab=results&notice="+(post.story?"storyPublished":"published"))
  }catch(e){
    report(e)
    if(studio){
      const failure=kind(e)
      return finish(failure==="empty"||failure==="permissions"||failure==="mismatch"||failure==="expired"?failure:"failed")
    }
    if(callback)return redirect("?notice=failed")
    if(kind(e)==="expired"&&page&&stage==="metrics"){
      await store.disconnect(scope,page.id).catch(report)
      return redirect("?notice=reauthorize")
    }
    if(!review&&stage==="discover"&&kind(e)==="empty")
      return problem("დასაკავშირებელი გვერდი ვერ ვიპოვეთ. Facebook-ზე მონიშნე გვერდი და მისი ბიზნესპორტფელი. გადაამოწმე, შეგიძლია თუ არა ამ გვერდზე გამოქვეყნება.",403)
    if(kind(e)==="permissions"||kind(e)==="empty"||kind(e)==="mismatch"||kind(e)==="expired")
      return problem(t("წვდომა ვერ დავადასტურეთ. აირჩიე გვერდის მფლობელი ბიზნესი და გვერდი, რომელზეც გამოქვეყნება შეგიძლია. შეამოწმე ნებართვები.",
        "We could not verify access. Choose the business that owns your Page and a Page you can publish to. Check the permissions."),403)
    if(stage==="metrics")return render("results",{posts:await postsForScope().catch(()=>[]),
      error:t("შედეგების განახლება ვერ მოხერხდა. სცადე მოგვიანებით.","Results unavailable. Please try again later.")},503)
    return problem(t("მოქმედება ვერ დასრულდა. შეამოწმე კავშირი და მოგვიანებით სცადე.","Could not complete the action. Check your connection and try again later."),503)
  }
}
