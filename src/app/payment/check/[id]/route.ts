// One-off hosted test checkouts issued from the server console, isolated from workspaces.
import {getDatabasePool} from "../../../_server/database"
import {testingPayments} from "../../../_server/sandbox"
import {merchantId,checkedUrl,status} from "../../../../lib/billing/flitt.mjs"

export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){
  const {id}=await params
  if(!testingPayments()||!/^[a-f0-9-]{36}$/.test(id))return new Response(null,{status:404})
  const {rows:[order]}=await getDatabasePool().query(`SELECT * FROM flitt_test_checks WHERE id=$1 AND merchant_id=$2
    AND scenario IN ('approve','decline') AND created_at>now()-interval '25 minutes'`,['unda-qa-'+id,merchantId()])
  if(!order)return new Response(null,{status:404})
  const state=await status(order)
  const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}
  if(state==="created"&&order.url&&!new URL(request.url).searchParams.has('done'))
    return new Response(null,{status:303,headers:{...headers,Location:checkedUrl(order.url)}})
  return new Response("UNDA / Flitt TEST · "+state,{headers})
}
export async function POST(_request:Request,{params}:{params:Promise<{id:string}>}){
  const {id}=await params
  if(!testingPayments()||!/^[a-f0-9-]{36}$/.test(id))return new Response(null,{status:404})
  return Response.redirect('https://app.unda.pro/payment/check/'+id+'?done=1',303)
}
