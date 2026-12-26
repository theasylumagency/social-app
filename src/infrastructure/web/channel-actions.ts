import type { ChannelStore, Job } from "../postgres/channel-store"
import { InstagramError, type InstagramAccount, type instagramProvider } from "../meta/instagram"
import type { FBConnection } from "../meta/facebook-types"
import { FacebookError, type createFacebook } from "../meta/facebook"
import type { facebookReelProvider } from "../meta/facebook-reel"
import { metaOrigin } from "../meta/pilot"

type FacebookReels=ReturnType<typeof facebookReelProvider>
export type ChannelDeps={
  db:Pick<ChannelStore,"move"|"file"|"files"|"child"|"measure">
  fb:FBConnection
  ig:{token:string;account:InstagramAccount}|null
  graph:Pick<ReturnType<typeof createFacebook>,"identity">
  instagram:ReturnType<typeof instagramProvider>
  facebook:Omit<FacebookReels,"metrics">&Partial<Pick<FacebookReels,"metrics">>
  sharing:boolean
}
export type Outcome="busy"|"pending"|"unknown"|"failed"|"ready"|"published"|"measured"|"unavailable"|"disabled"
const rejected=(e:unknown)=>(e instanceof InstagramError||e instanceof FacebookError)&&e.kind==="denied"
const link=(key:string)=>metaOrigin+"/api/meta/media/"+key

// Every network write follows an atomic database transition. A refresh
// may assemble carousel children but never invokes either publish method.
export async function channelAction(d:ChannelDeps,j:Job,action:"approve"|"refresh"|"publish"):Promise<Outcome>{
  const {db,fb,graph,facebook}=d
  const {id,caption,state,media_id,kind}=j
  if(j.channel==="facebook"){
    if(j.destination_id!==fb.page.id||kind!=="reel"||action==="publish")return "unavailable"
    await graph.identity(fb.token,fb.page)
    if(action==="refresh"){
      if(!media_id||!["unknown","processing","published"].includes(state))return "unavailable"
      if(state==="published"&&facebook.metrics){
        const results=await facebook.metrics(fb.token,media_id,fb.page.id)
        if(!results)return "unavailable"
        await db.measure(id,results)
        return "measured"
      }
      const receipt=await facebook.status(fb.token,media_id,fb.page.id)
      if(state==="published")return receipt.state==="published"?"published":"unavailable"
      if(receipt.state==="published"&&receipt.url)
        return await db.move(id,state,"published",{permalink:receipt.url})?"published":"busy"
      if(receipt.state==="failed")return await db.move(id,state,"failed")?"failed":"busy"
      return "pending"
    }
    if(state!=="draft")return "busy"
    const file=await db.file(id,0)
    if(file?.mime!=="video/mp4")return "unavailable"
    if(!await db.move(id,"draft","preparing"))return "busy"
    let step:"preparing"|"publishing"="preparing",sent=false
    try{
      const movie=await facebook.start(fb.token,fb.page.id)
      if(!await db.move(id,"preparing","publishing",{media_id:movie.id}))return "busy"
      step="publishing"
      await facebook.upload(fb.token,movie.id,file.bytes)
      await graph.identity(fb.token,fb.page)
      sent=true
      await facebook.finish(fb.token,fb.page.id,movie.id,caption)
      if(!await db.move(id,"publishing","processing"))return "unknown"
      return "pending"
    }catch(error){
      const outcome=sent&&!rejected(error)?"unknown":"failed"
      await db.move(id,step,outcome)
      return outcome
    }
  }
  return instagramAction({...d,pageId:fb.page.id},j,action)
}

export async function instagramAction(d:{
  db:Pick<ChannelStore,"move"|"files"|"child"|"measure">
  ig:ChannelDeps["ig"];instagram:ChannelDeps["instagram"];sharing:boolean;pageId:string
},j:Job,action:"approve"|"refresh"|"publish"):Promise<Outcome>{
  const {db,ig,instagram}=d
  const {id,caption,state,media_id,container_id,kind}=j
  if(j.channel!=="instagram"||!ig||ig.account.id!==j.destination_id||ig.account.pageId!==d.pageId)return "unavailable"
  const {account,token}=ig
  if((kind==="story"||kind==="video_story")&&account.accountType!=="BUSINESS")return "disabled"
  if(action==="refresh"&&state==="published"&&media_id){
    const results=await instagram.results(token,account,media_id)
    await db.measure(id,results)
    return "measured"
  }
  if(!d.sharing)return "disabled"
  if(action==="approve"&&state==="draft"){
    await instagram.identity(token,account.pageId,account.username,account.id)
    const files=await db.files(id)
    if(!files[0]||!await db.move(id,"draft","preparing"))return "busy"
    try{
      if(kind==="carousel"){
        await Promise.all(files.map(async f=>{
          const child=await instagram.create(token,account,{kind:"child",url:link(f.link_key)})
          await db.child(id,f.slot,child)
        }))
        return await db.move(id,"preparing","waiting")?"pending":"busy"
      }
      const url=link(files[0].link_key)
      const container=await instagram.create(token,account,kind==="story"||kind==="video_story"?
        {kind:"story",video:kind==="video_story",url,aiGenerated:true}:{kind,caption,url,aiGenerated:true})
      return await db.move(id,"preparing","waiting",{container_id:container})?"pending":"busy"
    }catch{
      // Containers are unpublished. No call to media_publish was made.
      await db.move(id,"preparing","failed")
      return "failed"
    }
  }
  if(state!=="waiting"||action==="approve")return "busy"
  await instagram.identity(token,account.pageId,account.username,account.id)
  if(kind==="carousel"&&!container_id&&action==="refresh"){
    const children=(await db.files(id)).map(f=>f.child_id)
    if(children.length<2||!children.every((v):v is string=>v!==null))return "unavailable"
    const statuses=await Promise.all(children.map(child=>instagram.status(token,child)))
    if(statuses.some(s=>s==="ERROR"||s==="EXPIRED"||s==="PUBLISHED")){
      await db.move(id,"waiting","failed")
      return "failed"
    }
    if(!statuses.every(s=>s==="FINISHED"))return "pending"
    if(!await db.move(id,"waiting","preparing"))return "busy"
    try{
      const parent=await instagram.create(token,account,{kind:"carousel",children,caption,aiGenerated:true})
      return await db.move(id,"preparing","waiting",{container_id:parent})?"pending":"busy"
    }catch{
      await db.move(id,"preparing","failed")
      return "failed"
    }
  }
  if(!container_id)return "unavailable"
  const status=await instagram.status(token,container_id)
  if(status==="IN_PROGRESS")return "pending"
  if(status!=="FINISHED"){
    const result=status==="PUBLISHED"?"unknown":"failed"
    return await db.move(id,"waiting",result)?result:"busy"
  }
  if(action==="refresh")return "ready"
  if(action!=="publish"||!await db.move(id,"waiting","publishing"))return "busy"
  try{
    const receipt=await instagram.publish(token,account,container_id)
    if(!await db.move(id,"publishing","published",{media_id:receipt}))return "unknown"
    return "published"
  }catch(error){
    const outcome=rejected(error)?"failed":"unknown"
    await db.move(id,"publishing",outcome)
    return outcome
  }
}
