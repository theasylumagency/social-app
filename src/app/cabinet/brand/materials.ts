import { authenticateAccountRequest, currentSession } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { reviewMaterial } from "../../../infrastructure/web/review-material"
import { limitedBody } from "../../_server/limited-body"
import { editMaterials, MaterialConflict, readMaterials } from "../../../infrastructure/postgres/brand-materials-store"

const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}
const error=(status:number)=>new Response(null,{status,headers})
export async function materialRequest(request:Request) {
  const params=new URL(request.url).searchParams
  const brand=params.get("brand"),mode=params.get("materials")
  if (!brand || brand.length>160) return error(400)
  if (request.method==="GET"){
    const session=await currentSession()
    if(!session?.user.emailVerified)return error(403)
    const data=await readMaterials(getDatabasePool(),session.user.id,brand)
    if(!data)return error(404)
    if(mode==="view")return Response.json(data,{headers})
    if(mode!=="download" && mode!=="growth")return error(400)
    const text=mode==="growth"?data.growth:data.markdown
    if(!text)return error(404)
    const filename=mode==="growth"?"Growth-Recommendation.md":"Brand-Materials.md"
    return new Response(text,{headers:{...headers,"Content-Type":"text/markdown; charset=utf-8",
      "Content-Disposition":'attachment; filename="'+filename+'"'}})
  }
  const access=await authenticateAccountRequest(request)
  if(access.error)return access.error
  if(mode==="review")return reviewMaterial(request,getDatabasePool(),access.session.user.id,brand)
  if(mode!=="edit"||request.headers.get("content-type")?.split(";")[0]!=="application/json")return error(400)
  let raw
  try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await limitedBody(request,65536)))}
  catch{return error(400)}
  if(typeof raw?.body!=="string" || raw.body.length>16000 || raw.body.includes("\0") ||
    typeof raw.version!=="string" || !/^[a-f0-9]{64}$/.test(raw.version))return error(400)
  try{
    return Response.json(await editMaterials(getDatabasePool(),access.session.user.id,brand,raw.body,raw.version),{headers})
  }catch(e){return error(e instanceof MaterialConflict ? 409 : 503)}
}
