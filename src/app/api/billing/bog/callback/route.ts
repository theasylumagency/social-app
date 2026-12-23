import { getDatabasePool } from "../../../../_server/database"
import { verifyCallback } from "../../../../../lib/billing/bog.mjs"
import { receiveBogEvent } from "../../../../../lib/billing/offers"

export async function POST(request: Request) {
  const signature = request.headers.get("Callback-Signature")
  if (!signature) return new Response(null,{status:401})
  if (Number(request.headers.get("content-length")) > 65536) return new Response(null,{status:413})
  const raw = await request.text()
  if(raw.length>65536)return new Response(null,{status:413})
  const ids = verifyCallback(raw,signature)
  if(!ids)return new Response(null,{status:401})
  try{
    return new Response(null,{status:await receiveBogEvent(getDatabasePool(),ids)?200:404})
  }catch{
    return new Response(null,{status:503})
  }
}
