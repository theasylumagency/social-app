import { days, shift, sum, type Amount, type Report, type Series, type Point } from "../../application/analytics/brand-overview"
import type { AccountScope } from "../postgres/overview-store"
import { ZernioClientError, type createZernioClient } from "./client"

type Row=Record<string,unknown>
type Client=ReturnType<typeof createZernioClient>
function object(value:unknown):Row {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid metrics response")
  return value as Row
}
function count(value:unknown):Amount {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:null
}

// Received metrics include activity on older posts. Count publications separately,
// on the actual publication day, never from the number of posts receiving traffic.
async function seriesFor(client:Client, scope:AccountScope, from:string, to:string, attribution:"received"|"publish") {
  const result=new Map<string,Row>()
  const first=shift(from,-1)
  for(let start=first;start<=to;start=shift(start,92)){
    const end=shift(start,91)<to?shift(start,91):to
    const query={accountId:scope.account,fromDate:start,toDate:end,granularity:"day",groupBy:"account",attribution,limit:"100"}
    const response=await client.request({method:"GET",path:"metrics/accounts",query})
    const data=object(response.data)
    if(response.status!==200||!Array.isArray(data.data)||object(data.pagination).hasMore!==false)throw Error("Incomplete response")
    for(const raw of data.data){
      const row=object(raw)
      if(row.accountId!==scope.account||row.platform!==scope.channel||row.profileId!==scope.profile||
          typeof row.date!=="string"||row.date<start||row.date>end||result.has(row.date))throw Error("Metrics outside scope")
      result.set(row.date,object(row.metrics))
    }
  }
  return result
}

export async function readSeries(client:Client, scope:AccountScope, from:string, to:string):Promise<Series>{
  const [received,published]=await Promise.all([seriesFor(client,scope,from,to,"received"),seriesFor(client,scope,from,to,"publish")])
  const points=Array.from({length:days(from,to)},(_,i):Point=>{
    const date=shift(from,i),row=received.get(date)
    const current=count(row?.followers),previous=count(received.get(shift(date,-1))?.followers)
    return {date,posts:count(published.get(date)?.postCount),views:count(row?.views),
      engagement:sum([count(row?.likes),count(row?.comments),count(row?.shares)]),
      followers:current!==null&&previous!==null?current-previous:null}
  })
  return {channel:scope.channel,points}
}

// Short-lived, bounded, in-process cache. A new binding or disconnection cannot reuse an old result.
type Entry={until:number;promise:Promise<Report>}
const cache=new Map<string,Entry>()
export async function brandReport(client:Client,owner:string,brand:string,scopes:AccountScope[],from:string,to:string):Promise<Report>{
  if(!scopes.length||scopes.some(s=>!s.allowed||!/^[a-zA-Z0-9_-]{1,128}$/.test(s.account)||s.account==="all"))return {status:"access"}
  const key=JSON.stringify([owner,brand,scopes,from,to])
  const previous=cache.get(key)
  if(previous&&previous.until>Date.now())return previous.promise
  const collect=async():Promise<Report>=>{
    try {
      const series=await Promise.all(scopes.map(s=>readSeries(client,s,from,to)))
      return {status:"ready",series}
    }catch(e){
      if(e instanceof ZernioClientError){
        if(e.status===429)return {status:"limit"}
        if([401,402,403].includes(e.status??0))return {status:"access"}
      }
      return {status:"unavailable"}
    }
  }
  if(cache.size>=128)cache.delete(cache.keys().next().value!)
  const entry={until:Date.now()+300_000,promise:collect()}
  cache.set(key,entry)
  const result=await entry.promise
  if(result.status!=="ready")entry.until=Date.now()+30_000
  return result
}
