import type {Pool} from "pg"
import {limitedBody} from "../../app/_server/limited-body"
import {visualUuid} from "../../application/visuals/input"
import {trialPath} from "../meta/pilot"
import {instagramConfig,shareInstagram,memberPilot} from "../meta/channel-config"
import {FacebookStore} from "../postgres/facebook-store"
import {ChannelStore} from "../postgres/channel-store"
import {Originals,VideoError,partSize,requireVideo,videoText} from "../postgres/original-store"
import {studioProfile} from "../postgres/studio-access"
import {videoPilot} from "../postgres/weekly-video-store"
import {movieResponse} from "./reel-video"

const headers={"Cache-Control":"private, no-store","Cross-Origin-Resource-Policy":"same-origin","X-Content-Type-Options":"nosniff"}
const json=(data:unknown,status=200)=>Response.json(data,{status,headers})
type Target={key:string;channel:"facebook"|"instagram";kind:"reel"|"video_story";destination_id:string;label:string}

async function channels(pool:Pool,ownerId:string,brandId:string,sessionId:string){
  const scope={ownerId,brandId,sessionId,review:false}
  const pilot=await memberPilot(pool,ownerId,brandId)
  if(!pilot?.graph.businessId||pilot.ownerId!==ownerId)return
  const fb=await new FacebookStore(pool,pilot.key).connection(scope)
  if(!fb||fb.page.id!==pilot.pageId||fb.page.businessId!==pilot.graph.businessId)return
  const db=new ChannelStore(pool,pilot.key,scope)
  const choices:Target[]=[{key:"facebook-reel",channel:"facebook",kind:"reel",destination_id:fb.page.id,label:fb.page.name}]
  const config=instagramConfig(pilot)
  const expected=pilot.instagram?.username??(pilot.pageId==="1549294398259662"?"unda_pro":"")
  if(shareInstagram()&&expected&&/^[1-9]\d{0,31}$/.test(config)&&!["1493160016340974","1133523323058693","1157543387094052"].includes(config)){
    const account=(await db.connection())?.account
    if(account?.pageId===pilot.pageId&&account.username.toLowerCase()===expected.toLowerCase()&&
        (!pilot.instagram||account.id===pilot.instagram.id)){
      const destination={destination_id:account.id,label:"@"+account.username}
      choices.push({key:"instagram-reel",channel:"instagram",kind:"reel",...destination})
      if(pilot.instagram?.businessVerified&&account.accountType==="BUSINESS")
        choices.push({key:"instagram-video_story",channel:"instagram",kind:"video_story",...destination})
    }
  }
  return {db,choices}
}
async function body(request:Request,limit:number){
  try{return await limitedBody(request,limit)}
  catch{throw new VideoError(413,"მოთხოვნა ზედმეტად დიდია.")}
}
async function readJson(request:Request){
  try{
    const input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await body(request,16384)))
    requireVideo(input&&typeof input==="object"&&!Array.isArray(input))
    return input as Record<string,unknown>
  }catch(err){
    if(err instanceof VideoError)throw err
    throw new VideoError(400,"შეამოწმე შევსებული ველები.")
  }
}

// The route supplies the authenticated member. Neither IDs nor approval for a
// destination can be derived from the uploaded file or an analysis result.
export async function originalFlow(request:Request,pool:Pool,owner:string,session:string){
  try{
    const params=new URL(request.url).searchParams,action=params.get("original")
    const brand=params.get("brand")??"",id=params.get("id")
    requireVideo([...params.keys()].every(k=>params.getAll(k).length===1))
    requireVideo(videoPilot(owner)&&brand.length>0&&brand.length<=160&&!brand.includes("\0")&&
      await studioProfile(pool,owner,brand),403,"შეამოწმე ბრენდი და გამოწერა.")
    const store=new Originals(pool,owner,brand)
    if(request.method==="GET"||request.method==="HEAD"){
      if(action==="list"){
        const options=await channels(pool,owner,brand,session)
        return json({videos:await store.list(),destinations:options?.choices.map(c=>c.key)??[]})
      }
      if(action==="video")return movieResponse(request,await store.video(id))
      if(action==="status"){
        const state=await store.status(id,params.get("task"))
        return state?json(state):json({pending:true},202)
      }
      return json({},404)
    }
    requireVideo(request.method==="POST",405)
    const mime=request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if(action==="chunk"){
      const index=params.get("index")??""
      requireVideo(mime==="application/octet-stream"&&/^(0|[1-9]\d{0,2})$/.test(index))
      await store.append(id,Number(index),Buffer.from(await body(request,partSize)))
      return json({ok:true})
    }
    requireVideo(mime==="application/json",415)
    const input=await readJson(request)
    if(action==="begin")return json(await store.begin(input),201)
    if(action==="finish"||action==="analyze"){
      await store.enqueue(input.id,action,input)
      return json({pending:true},202)
    }
    if(action==="remove"){
      await store.remove(input.id)
      return json({ok:true})
    }
    if(action==="draft"){
      const caption=videoText(input.caption,2200)
      requireVideo(visualUuid(input.id)&&input.reviewed===true)
      const links=await channels(pool,owner,brand,session)
      const target=links?.choices.find(c=>c.key===input.destination)
      requireVideo(links&&target&&(target.kind!=="video_story"||!caption),409,"არხი მიუწვდომელია. გადაამოწმე კავშირი.")
      const {channel,kind,label,destination_id}=target
      const job=await links.db.draft({channel,kind,label,destination_id,caption,source_reel:null,source_video:input.id,images:[]})
      return json({href:trialPath+"?panel=channels&brand="+encodeURIComponent(brand)+"&id="+job})
    }
    return json({},404)
  }catch(error){
    if(error instanceof VideoError)return json({error:error.message},error.status)
    return json({error:"მოქმედება ვერ დავადასტურეთ. ხელახლა ცდამდე განაახლე სია."},503)
  }
}
