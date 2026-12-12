import { orders, testingPayments } from "../../../_server/sandbox"
export async function POST(_request:Request,{params}:{params:Promise<{id:string}>}){
  if(!testingPayments()) return new Response(null,{status:404})
  const {id}=await params
  if(/^unda-[a-f0-9-]{36}$/.test(id)) await orders().notify(id)
  return new Response("OK")
}
