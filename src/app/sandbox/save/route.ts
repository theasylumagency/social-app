import { authenticateAccountRequest } from "../../_server/auth"
import { orders,testingPayments } from "../../_server/sandbox"
export async function POST(request:Request){
  if(!testingPayments()) return new Response(null,{status:404})
  const auth=await authenticateAccountRequest(request)
  if(auth.error) return auth.error
  const data=await request.formData()
  const website=data.get("website"),notes=data.get("notes")
  if(typeof website!=="string"||typeof notes!=="string") return new Response(null,{status:400})
  const ok=await orders().save(auth.session.user.id,website.trim(),notes.trim())
  return Response.json({ok},{status:ok?200:422})
}
