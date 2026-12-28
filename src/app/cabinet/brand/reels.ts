import { currentSession,authenticateAccountRequest } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { limitedBody } from "../../_server/limited-body"
import { reelView,reelAction,ReelError,readMovie } from "../../../infrastructure/postgres/reel-store"
import { movieResponse } from "../../../infrastructure/web/reel-video"

const headers = {"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}
function allowed(owner:string) {
  return process.env.UNDA_ACCESS_MODE==="closed-beta" && process.env.META_TRIAL_OWNER_ID===owner &&
    process.env.BILLING_MODE==="flitt-sandbox" && (process.env.SOCIAL_PUBLISHING_ENABLED??"false")==="false"
}
const failure=(e:unknown)=>new Response(null,{headers,status:e instanceof ReelError?e.status:503})

export async function getReels(request:Request) {
  const session=await currentSession()
  if(!session?.user.emailVerified||!allowed(session.user.id))return new Response(null,{status:403,headers})
  const pool=getDatabasePool(),owner=session.user.id
  const params=new URL(request.url).searchParams
  const brand=params.get("brand")??""
  if(!brand||brand.length>160)return new Response(null,{status:400,headers})
  try {
    if(params.get("reel")==="video") {
      const film=await readMovie(pool,owner,brand,params.get("id")??"")
      return film?movieResponse(request,film):new Response(null,{status:404,headers})
    }
    if(params.get("reel")!=="list")throw new ReelError(404)
    return Response.json(await reelView(pool,owner,brand),{headers})
  }catch(e){return failure(e)}
}
export async function postReels(request:Request) {
  const auth=await authenticateAccountRequest(request)
  if(auth.error)return auth.error
  const owner=auth.session.user.id
  if(!allowed(owner)) return new Response(null,{status:403,headers})
  if(new URL(request.url).searchParams.get("reel")!=="action"||
    request.headers.get("content-type")?.split(";")[0]!=="application/json")return new Response(null,{status:400,headers})
  let raw
  try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await limitedBody(request,16384)))}
  catch{return new Response(null,{status:400,headers})}
  try{
    const pool=getDatabasePool()
    if(["direct","render","inspect","references"].includes(raw?.action)&&!(await pool.query(
      "SELECT 1 FROM reel_worker WHERE owner_id=$1 AND last_seen>now()-interval '90 seconds'",[owner])).rowCount)throw new ReelError(503)
    await reelAction(pool,owner,raw)
    return Response.json(await reelView(pool,owner,raw.brand.trim()),{headers})
  }catch(e){return failure(e)}
}
