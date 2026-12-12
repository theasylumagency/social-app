import { receive } from "../../../lib/billing/events"
import { getDatabasePool } from "../../_server/database"
import { testingPayments } from "../../_server/sandbox"
export async function POST(request:Request) {
  if(!testingPayments())return new Response(null,{status:404})
  try{return await receive(getDatabasePool(),request,"subscription")}
  catch{return new Response(null,{status:503})}
}
