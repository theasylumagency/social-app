import { authenticateAccountRequest, currentSession } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { reviewMaterial } from "../../../infrastructure/web/review-material"
import { limitedBody } from "../../_server/limited-body"
import { editMaterials, MaterialConflict, readMaterials } from "../../../infrastructure/postgres/brand-materials-store"

import { studioProfile } from "../../../infrastructure/postgres/studio-access"
import type { MaterialView } from "../../../lib/brand/materials"

const personal=({body,version,previous}:MaterialView)=>({body,version,previous})
async function available(owner:string,brand:string){
  const db=getDatabasePool()
  return !!await studioProfile(db,owner,brand)&&!!(await db.query(
    "SELECT 1 FROM brand_discovery_sessions WHERE owner_user_id=$1 AND brand_id=$2 AND status IN ('ready','confirmed') LIMIT 1",
    [owner,brand])).rowCount
}
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}
const error=(status:number)=>new Response(null,{status,headers})
export async function materialRequest(request:Request) {
  const params=new URL(request.url).searchParams
  const brand=params.get("brand"),mode=params.get("materials")
  if (!brand || brand.length>160) return error(400)
  if (request.method==="GET"){
    const session=await currentSession()
    if(!session?.user.emailVerified)return error(403)
    if(mode!=="view"||!await available(session.user.id,brand))return error(404)
    const data=await readMaterials(getDatabasePool(),session.user.id,brand)
    if(!data)return error(404)
    return Response.json(personal(data),{headers})
  }
  const access=await authenticateAccountRequest(request)
  if(access.error)return access.error
  if(!access.session.user.emailVerified||!await available(access.session.user.id,brand))return error(403)
  if(mode==="review")return reviewMaterial(request,getDatabasePool(),access.session.user.id,brand)
  if(mode!=="edit"||request.headers.get("content-type")?.split(";")[0]!=="application/json")return error(400)
  let raw
  try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await limitedBody(request,65536)))}
  catch{return error(400)}
  if(typeof raw?.body!=="string" || raw.body.length>16000 || raw.body.includes("\0") ||
    typeof raw.version!=="string" || !/^[a-f0-9]{64}$/.test(raw.version))return error(400)
  try{
    return Response.json(personal(await editMaterials(getDatabasePool(),access.session.user.id,brand,raw.body,raw.version)),{headers})
  }catch(e){return error(e instanceof MaterialConflict ? 409 : 503)}
}
