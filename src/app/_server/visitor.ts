import "server-only"
import { createHmac,randomBytes } from "node:crypto"
import { cookies,headers } from "next/headers"

export async function visitor(create=false){
  const jar=await cookies()
  const name=process.env.NODE_ENV==="production"?"__Host-unda-preview":"unda-preview"
  let token=jar.get(name)?.value
  if(!token||!/^[a-f0-9]{64}$/.test(token)){
    token=randomBytes(32).toString("hex")
    if(create)jar.set(name,token,{path:"/",secure:process.env.NODE_ENV==="production",httpOnly:true,sameSite:"lax",maxAge:604800})
  }
  const secret=process.env.BETTER_AUTH_SECRET
  if(!secret)throw Error("missing configuration")
  const digest=(key:string)=>createHmac("sha256",secret).update(key).digest("hex")
  return {browser:digest("visit:"+token),network:digest("network:"+((await headers()).get("x-real-ip")??"local"))}
}
