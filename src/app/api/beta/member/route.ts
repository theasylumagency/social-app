import { getAuth } from "../../../_server/auth"
import { betaMember } from "../../../../lib/auth/beta"
export const runtime="nodejs"
export const dynamic="force-dynamic"

// Nginx internal subrequest. No response bodies, redirects or credentials.
export async function GET(request:Request){
  const response=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"private, no-store"}})
  if(process.env.UNDA_ACCESS_MODE!=="closed-beta")return response(403)
  if(!request.headers.get("cookie"))return response(401)
  try{
    const session=await getAuth().api.getSession({headers:request.headers,query:{disableRefresh:true}})
    return response(session?.user.emailVerified && betaMember(session.user.id)?204:401)
  }catch{return response(403)}
}
