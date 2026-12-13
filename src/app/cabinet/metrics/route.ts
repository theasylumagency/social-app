import { authenticateAccountRequest } from "../../_server/auth"
import { testingPayments } from "../../_server/sandbox"
import { getDatabasePool } from "../../_server/database"
import { overviewAccounts } from "../../../infrastructure/postgres/overview-store"
import { readZernioEnvironment } from "../../../infrastructure/zernio/environment"
import { createZernioClient } from "../../../infrastructure/zernio/client"
import { brandReport } from "../../../infrastructure/zernio/brand-overview"
import { days,shift,utcDate,validPeriod,type Report } from "../../../application/analytics/brand-overview"

const respond=(body:Report,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}})
export async function POST(request:Request){
  const access=await authenticateAccountRequest(request)
  if(access.error)return access.error
  const owner=access.session.user.id
  if(!testingPayments())return respond({status:"access"},403)
  const params=new URL(request.url).searchParams
  const brand=params.get("brand")??"",from=params.get("from")??"",to=params.get("to")??""
  const last=shift(utcDate(Date.now()),-1)
  if(!brand||brand.length>200||!validPeriod(from,to,last))return respond({status:"unavailable"},400)
  const scopes=await overviewAccounts(getDatabasePool(),owner,brand)
  if(!scopes.length)return respond({status:"access"},403)
  const apiKey=process.env.ZERNIO_ANALYTICS_KEY?.trim()
  if(!apiKey)return respond({status:"pending"})
  const client=createZernioClient({...readZernioEnvironment(),apiKey},{timeoutMs:6500})
  // All presets share a single window. Custom periods include a full, equal-length comparison.
  const initial=to===last&&days(from,to)<=45
  const first=initial?shift(last,-89):shift(from,-days(from,to))
  return respond(await brandReport(client,owner,brand,scopes,first,to))
}
