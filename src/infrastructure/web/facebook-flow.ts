import { createHmac, timingSafeEqual } from "node:crypto"
import sharp from "sharp"
import { type createFacebook, FacebookError, type FacebookScope, type FacebookPage } from "../meta/facebook"
import type { FBStorage, FBScope, FBScreen, FBPhoto, FBConnection } from "../meta/facebook-types"
import { callbackPath, metaOrigin, trialPath } from "../meta/pilot"
import { facebookHtml } from "./facebook-view"

type Deps = {
  scope:FBScope; assets:FacebookScope; store:FBStorage; graph:ReturnType<typeof createFacebook>
  key:string; canPublish:boolean; seed?:()=>Promise<string>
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
async function readForm(r:Request){
  const type=r.headers.get("content-type")??""
  if(!/^(multipart\/form-data|application\/x-www-form-urlencoded)(?:;|$)/i.test(type))return null
  const max=type.startsWith("multipart")?4_194_304:90_000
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
async function sanitizePhoto(file:File):Promise<FBPhoto>{
  if(file.size>4_000_000||!["image/jpeg","image/png","image/webp"].includes(file.type))throw new Error("Photo")
  const pipeline=sharp(Buffer.from(await file.arrayBuffer()),{limitInputPixels:20_000_000,failOn:"warning"})
  const info=await pipeline.metadata()
  if(file.type!=="image/"+info.format||(info.pages??1)!==1)throw new Error("Photo")
  const bytes=await pipeline.rotate().resize(2048,2048,{fit:"inside",withoutEnlargement:true})
    .flatten({background:"#ffffff"}).jpeg({quality:87}).toBuffer()
  if(bytes.length>4_000_000)throw new Error("Photo")
  return {bytes,mime:"image/jpeg"}
}
const equal=(a:string,b:string)=>a.length===b.length&&/^[\w-]{43}$/.test(a)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const kind=(error:unknown)=>error instanceof FacebookError?error.kind:"internal"

export async function facebookFlow(request:Request,deps:Deps):Promise<Response>{
  const {scope,store,graph,assets,key,canPublish}=deps
  const {review}=scope, path=review?"/api/meta/review":trialPath
  const {pathname,searchParams:q}=new URL(request.url)
  const callback=pathname===callbackPath
  if(review!==assets.review||(!callback&&pathname!==path))return response(null,404)
  const t=(ka:string,en:string)=>review?en:ka
  const csrf=(...purpose:string[])=>createHmac("sha256",Buffer.from(key,"base64"))
    .update(JSON.stringify(["fb.form.v1",scope.sessionId,scope.ownerId,scope.brandId,review,...purpose])).digest("base64url")
  const redirect=(suffix="")=>response(null,303,undefined,path+suffix)
  const allowed=(p:FacebookPage)=>review?p.businessId!==assets.businessId&&p.id!==assets.pageId:
    p.businessId===assets.businessId&&p.id===assets.pageId
  const notices:Record<string,string>={
    renewed:t("კავშირი განახლდა. პოსტები და მონახაზები შენარჩუნებულია.","Access renewed. Your posts and drafts are unchanged."),
    cancelled:t("დაკავშირება გააუქმე.","Connection cancelled."),
    expired:t("დაკავშირების დრო ამოიწურა. სცადე თავიდან.","The connection request expired. Please start again."),
    failed:t("Facebook-მა წვდომა არ მოგვცა. თავიდან სცადე.","Facebook did not grant access. Please start again."),
    limited:t("გვერდი დაკავშირებულია. ნახვების მონაცემებისთვის წვდომა შეზღუდულია.","Connected with limited access to insights."),
    disconnected:t("პირდაპირი კავშირი გათიშულია.","Direct connection removed."),
    published:t("პოსტი გამოქვეყნდა.","Post published."),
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
    return response(facebookHtml({review,path,tab,csrf:csrf(),page,posts:[],canPublish,
      ...(Object.hasOwn(notices,notice)?{notice:notices[notice]!}:{}),...extra}),status)
  }
  const problem=(error:string,status=400)=>render("connections",{error},status)
  const stale=()=>problem(t("ეს მოქმედება აღარ არის ხელმისაწვდომი. თავიდან გახსენი გვერდი.","This action is no longer available. Reload the page."),409)
  let stage="entry"
  const report=(e:unknown)=>console.warn("UNDA_FACEBOOK",stage,kind(e))
  async function measure(c:FBConnection,id:string,postId:string){
    stage="metrics"
    const result=await graph.results(c.token,c.page,postId)
    await store.measured(scope,id,result)
  }
  try {
    if([...q.keys()].some(k=>q.getAll(k).length!==1))return response(null,400)
    if(callback){
      if(request.method!=="GET")return response(null,405)
      stage="callback"
      const state=q.get("state")??""
      if(!/^fb_[\w-]{40}$/.test(state)||readCookie(request,routeCookie)!==(review?"review":"owner")||
         !await store.consume(scope,state))return redirect("?notice=expired")
      if(q.has("error"))return redirect(q.get("error")==="access_denied"?"?notice=cancelled":"?notice=failed")
      stage="exchange"
      const token=await graph.exchange(q.get("code")??"")
      stage="choice"
      const choice=await store.select(scope,token)
      const next=redirect("?tab=select")
      next.headers.set("Set-Cookie",cookie(choiceCookie,choice,300))
      return next
    }
    if(request.method==="POST"&&request.headers.get("origin")!==metaOrigin)return response(null,403)
    if(request.method!=="GET"&&request.method!=="POST")return response(null,405)
    stage="connection"
    const c=await store.connection(scope)
    if(c&&!allowed(c.page))return response(null,403)
    page=c?.page??null
    if(request.method==="GET"){
      if(q.has("photo")){
        const photo=await store.photo(scope,q.get("photo")!)
        return photo?response(Uint8Array.from(photo.bytes).buffer,200,photo.mime):response(null,404)
      }
      const tab=q.get("tab")
      if(tab==="select"){
        stage="discover"
        const choice=readCookie(request,choiceCookie)
        const token=choice&&await store.peek(scope,choice)
        if(!token)return redirect("?notice=expired")
        const data=await graph.discoverWithPermissions(token,assets)
        const pages=data.pages.filter(p=>allowed(p)&&(!page||(page.id===p.id&&page.businessId===p.businessId)))
        if(!pages.length)throw new FacebookError("empty")
        return render("select",{pages,key:choice})
      }
      if(tab==="posts"||tab==="results"){
        const posts=await store.list(scope)
        const seed=tab==="posts"&&page&&deps.seed?await deps.seed():""
        return render(tab,{posts,...(seed?{seed}:{})})
      }
      if(tab==="preview"||tab==="edit"){
        const post=await store.post(scope,q.get("id")??"")
        if(!post||!allowed(post.page))return stale()
        return render(tab,{post,csrf:tab==="preview"&&post.status==="draft"?csrf("publish",post.id,post.page.id):csrf()})
      }
      if(tab==="disconnect"&&page)return render(tab,{csrf:csrf("disconnect",page.id)})
      return render("connections")
    }

    if(q.size)return response(null,400)
    const form=await readForm(request).catch(()=>null)
    if(!form)return response(null,400)
    const field=(k:string)=>{const value=form.get(k);return typeof value==="string"?value:""}
    const action=field("action"),id=field("id"),pageId=field("pageId")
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
      const token=await store.take(scope,choice)
      if(!token)return redirect("?notice=expired")
      let suffix="?notice=cancelled"
      if(action==="select"){
        stage="confirm"
        const selected=(await graph.discover(token,assets)).find(p=>p.id===pageId&&allowed(p))
        if(!selected||(page&&(page.id!==selected.id||page.businessId!==selected.businessId)))return stale()
        stage="connect"
        const binding=await graph.connect(token,selected,assets)
        if(!allowed(binding.page)||binding.page.id!==pageId)return stale()
        stage="bind"
        await store.bind(scope,{page:binding.page,token:binding.token})
        suffix=binding.readInsights?(page?"?notice=renewed":""):"?notice=limited"
      }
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
      const invalid=(error:string,status=400)=>render("posts",{seed:message,error},status)
      if(!message||message.includes("\0")||Array.from(message).length>5000)
        return invalid(t("ჩაწერე პოსტის ტექსტი 5 000 სიმბოლოს ფარგლებში.","Enter a post of up to 5,000 characters."))
      let photo:FBPhoto|null=null
      const upload=form.get("photo")
      if(upload&&typeof upload!=="string"&&upload.size){
        try{photo=await sanitizePhoto(upload)}catch{
          return invalid(t("ფოტო ვერ დამუშავდა. აირჩიე JPG, PNG ან WebP, მაქსიმუმ 4 მბ და 20 მეგაპიქსელი.","Choose a valid JPG, PNG or WebP up to 4 MB and 20 megapixels."))
        }
      }else if(field("keepPhoto")==="1"){
        const source=await store.post(scope,field("sourceId"))
        if(!source||source.page.id!==page.id||source.status!=="draft"||!source.photo)return stale()
        photo=await store.photo(scope,source.id)
        if(!photo)return stale()
      }else if(typeof upload==="string"||upload?.name)return invalid(t("ფაილი ცარიელია.","The file is empty."))
      try{
        const saved=await store.draft(scope,page.id,message,photo)
        return redirect("?tab=preview&id="+encodeURIComponent(saved.id))
      }catch(e){
        if(e instanceof Error&&e.message==="Facebook draft rate limited")
          return invalid(t("ამ საათში 25 მონახაზი შეინახე. მოგვიანებით სცადე.","25 drafts saved this hour. Please try again later."),429)
        throw e
      }
    }
    if(action!=="publish"&&action!=="refresh")return response(null,400)
    const post=await store.post(scope,id)
    if(!post||post.page.id!==page.id||post.page.businessId!==page.businessId)return stale()
    if(action==="refresh"){
      if(post.status!=="published"||!post.postId)return stale()
      await measure(c,id,post.postId)
      return redirect("?tab=results&notice=refreshed")
    }
    if(!canPublish||pageId!==page.id)return response(null,403)
    if(post.status!=="draft")return stale()
    const photo=post.photo?await store.photo(scope,id):null
    if(post.photo&&!photo)return stale()
    stage="claim"
    if(!await store.claim(scope,id,page.id))return redirect("?tab=results&notice=duplicate")
    stage="publish"
    let postId:string
    try{
      postId=await graph.publish(c.token,page,post.message,photo??undefined)
    }catch(e){
      report(e)
      const uncertain=!(e instanceof FacebookError)||e.kind==="unknown"
      await store.finish(scope,id,uncertain?"unknown":"rejected",null).catch(report)
      if(kind(e)==="expired"){
        await store.disconnect(scope,page.id)
        return redirect("?notice=reauthorize")
      }
      return redirect(uncertain?"?tab=results&notice=uncertain":"?tab=posts&notice=rejected")
    }
    stage="receipt"
    try{await store.finish(scope,id,"published",postId)}catch(e){
      report(e)
      return redirect("?tab=results&notice=uncertain")
    }
    try{await measure(c,id,postId)}catch(e){
      report(e)
      return redirect("?tab=results&notice=delayed")
    }
    return redirect("?tab=results&notice=published")
  }catch(e){
    report(e)
    if(callback)return redirect("?notice=failed")
    if(kind(e)==="expired"&&page&&stage==="metrics"){
      await store.disconnect(scope,page.id).catch(report)
      return redirect("?notice=reauthorize")
    }
    if(kind(e)==="permissions"||kind(e)==="empty"||kind(e)==="mismatch"||kind(e)==="expired")
      return problem(t("წვდომა ვერ დავადასტურეთ. აირჩიე გვერდის მფლობელი ბიზნესი და გვერდი, რომელზეც გამოქვეყნება შეგიძლია. შეამოწმე ნებართვები.",
        "We could not verify access. Choose the business that owns your Page and a Page you can publish to. Check the permissions."),403)
    if(stage==="metrics")return render("results",{posts:await store.list(scope).catch(()=>[]),
      error:t("შედეგების განახლება ვერ მოხერხდა. სცადე მოგვიანებით.","Results unavailable. Please try again later.")},503)
    return problem(t("მოქმედება ვერ დასრულდა. შეამოწმე კავშირი და მოგვიანებით სცადე.","Could not complete the action. Check your connection and try again later."),503)
  }
}
