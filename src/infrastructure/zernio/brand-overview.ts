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

type AccountQuery = {
  metrics: string
  granularity: "day" | "total"
  attribution: "received" | "publish"
  fromDate?: string
  toDate?: string
}

async function accountMetrics(client:Client,scope:AccountScope,request:AccountQuery) {
  const query={accountId:scope.account,groupBy:"account",origin:"all",limit:"100",...request}
  const result=new Map<string,Row>()
  let cursor:string|undefined
  // One account, at most 180 daily rows in a comparison. Keep pagination
  // bounded and reject a partial or repeated page instead of dropping days.
  for(let i=0;i<10;i++){
    const response=await client.request({method:"GET",path:"metrics/accounts",query:{...query,...(cursor?{cursor}:{})}})
    const data=object(response.data),meta=object(data.meta),pagination=object(data.pagination)
    if(response.status!==200||!Array.isArray(data.data)||meta.entity!=="accounts"||meta.groupBy!=="account"
       ||meta.attribution!==request.attribution||meta.granularity!==request.granularity||meta.stale===true)throw Error("Invalid account report")
    for(const raw of data.data){
      const row=object(raw)
      if(row.accountId!==scope.account||row.platform!==scope.channel||row.profileId!==scope.profile||
        typeof row.date!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(row.date)||result.has(row.date)||
        (request.fromDate&&row.date<request.fromDate)||(request.toDate&&row.date>request.toDate))throw Error("Metrics outside scope")
      result.set(row.date,object(row.metrics))
    }
    if(pagination.hasMore===false){
      if(request.granularity==="total"&&result.size>1)throw Error("Unexpected account totals")
      return result
    }
    if(pagination.hasMore!==true||typeof pagination.nextCursor!=="string"||!pagination.nextCursor||
       pagination.nextCursor===cursor||pagination.nextCursor.length>8000)throw Error("Incomplete account metrics")
    cursor=pagination.nextCursor
  }
  throw Error("Account metrics page limit exceeded")
}

// Only infer quiet days if the provider's total agrees with all reported counts.
async function publications(client:Client,scope:AccountScope,from:string,to:string) {
  const query={metrics:"postCount",attribution:"publish",fromDate:from,toDate:to} as const
  const daily=await accountMetrics(client,scope,{...query,granularity:"day"})
  const result=new Map([...daily].map(([date,m])=>[date,count(m.postCount)]))
  if(result.size===days(from,to))return {result,complete:true}
  const totals=await accountMetrics(client,scope,{...query,granularity:"total"}).catch(()=>null)
  const total=count(totals?.values().next().value?.postCount)
  return {result,complete:total!==null&&total===(result.size?sum([...result.values()]):0)}
}

// A current count is not evidence of past follower growth.
async function audience(client:Client,scope:AccountScope){
  const total=await accountMetrics(client,scope,{metrics:"followers",granularity:"total",attribution:"publish"})
  return count(total.values().next().value?.followers)
}

// Facebook's native Page activity can predate any imported post history.
async function facebook(client:Client,scope:AccountScope,from:string,to:string) {
  const view=new Map<string,Amount>(),engagement=new Map<string,Amount>(),followers=new Map<string,Amount>()
  const metrics={page_media_view:view,page_post_engagements:engagement,page_follows:followers}
  for(let start=shift(from,-1);start<=to;start=shift(start,88)){
    const end=shift(start,87)<to?shift(start,87):to
    const response=await client.request({method:"GET",path:"metrics/insights",
      query:{accountId:scope.account,fromDate:start,toDate:end,granularity:"day",metrics:Object.keys(metrics).join(",")}})
    const data=object(response.data),meta=object(data.meta)
    if(response.status!==200||meta.entity!=="insights"||meta.accountId!==scope.account||meta.platform!=="facebook"||
      meta.granularity!=="day"||meta.stale===true||meta.platformPostId!=null||!Array.isArray(data.data)||
      object(data.pagination).hasMore!==false)throw Error("Invalid Page insights")
    const unavailable=new Set(Array.isArray(meta.unavailableMetrics)?meta.unavailableMetrics.map(item=>object(item).metric):[])
    for(const raw of data.data){
      const row=object(raw),m=object(row.metrics)
      if(typeof row.date!=="string"||row.date<start||row.date>end||view.has(row.date))throw Error("Unexpected Page day")
      for(const [name,map] of Object.entries(metrics))map.set(row.date,unavailable.has(name)?null:count(m[name]))
    }
  }
  return {view,engagement,followers}
}

// Instagram and LinkedIn use the interactions received on each day, including
// older publications. Missing views (e.g. LinkedIn) are never replaced by impressions.
async function received(client:Client,scope:AccountScope,from:string,to:string) {
  const view=new Map<string,Amount>(),engagement=new Map<string,Amount>(),followers=new Map<string,Amount>()
  for(let start=shift(from,-1);start<=to;start=shift(start,92)){
    const end=shift(start,91)<to?shift(start,91):to
    const data=await accountMetrics(client,scope,{fromDate:start,toDate:end,granularity:"day",
      attribution:"received",metrics:"views,likes,comments,shares,followers"})
    for(const [date,m] of data){
      view.set(date,count(m.views))
      engagement.set(date,sum([count(m.likes),count(m.comments),count(m.shares)]))
      followers.set(date,count(m.followers))
    }
  }
  return {view,engagement,followers}
}

export async function readSeries(client:Client, scope:AccountScope, from:string, to:string):Promise<Series>{
  const read=scope.channel==="facebook"?facebook:received
  const [metrics,published,currentFollowers]=await Promise.all([
    read(client,scope,from,to),publications(client,scope,from,to).catch(()=>({result:new Map<string,Amount>(),complete:false})),
    audience(client,scope).catch(()=>null)
  ])
  const points=Array.from({length:days(from,to)},(_,i):Point=>{
    const date=shift(from,i),current=metrics.followers.get(date),previous=metrics.followers.get(shift(date,-1))
    // A period total alone cannot establish that a page already existed on
    // a missing day. An explicit zero in the daily report always survives.
    const posts=published.result.get(date)
    const covered=metrics.view.get(date)!=null||metrics.engagement.get(date)!=null||current!=null
    return {date,posts:posts===undefined&&covered&&published.complete?0:posts??null,views:metrics.view.get(date)??null,engagement:metrics.engagement.get(date)??null,
      followers:current!=null&&previous!=null?current-previous:null}
  })
  return {channel:scope.channel,points,currentFollowers}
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
