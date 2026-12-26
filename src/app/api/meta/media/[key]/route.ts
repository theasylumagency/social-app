import { movieResponse } from "../../../../../infrastructure/web/reel-video"
import { metaPilot } from "../../../../../infrastructure/meta/pilot"
import { shareInstagram } from "../../../../../infrastructure/meta/channel-config"
import { publicChannelFile } from "../../../../../infrastructure/postgres/channel-store"
import { FacebookStore } from "../../../../../infrastructure/postgres/facebook-store"
import { getDatabasePool } from "../../../../_server/database"

export const runtime="nodejs"
export const dynamic="force-dynamic"

export async function GET(request:Request){
  const headers=new Headers({"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
    "X-Robots-Tag":"noindex, nofollow, noarchive","Referrer-Policy":"no-referrer"})
  const missing=()=>new Response(null,{status:404,headers})
  try {
    const url=new URL(request.url)
    const key=/^\/api\/meta\/media\/([a-zA-Z0-9_-]{43})$/.exec(url.pathname)?.[1]
    if(!key||url.search||process.env.UNDA_ACCESS_MODE!=="closed-beta")return missing()
    const pilot=metaPilot()
    if(!pilot?.graph.businessId)return missing()
    const pool=getDatabasePool()
    const card=await new FacebookStore(pool,pilot.key).publicPhoto(key)
    const photo=card??(shareInstagram()?await publicChannelFile(pool,key):null)
    if(!photo||!["image/jpeg","image/png","video/mp4"].includes(photo.mime))return missing()
    if(photo.mime==="video/mp4"){
      const response=movieResponse(request,Buffer.from(photo.bytes))
      headers.forEach((value,key)=>response.headers.set(key,value))
      return response
    }
    headers.set("Content-Type",photo.mime)
    headers.set("Content-Length",String(photo.bytes.length))
    return new Response(request.method==="HEAD"?null:Uint8Array.from(photo.bytes),{headers})
  }catch{return missing()}
}
export { GET as HEAD }
