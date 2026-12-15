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

// A completed publication report can omit quiet days. Fill those only if the
// daily counts reconcile with the provider's explicit all-source total.
async function publications(client:Client,scope:AccountScope,from:string,to:string) {
  const response=await client.request({method:"GET",path:"analytics/daily-metrics",
    query:{accountId:scope.account,platform:scope.channel,fromDate:from,toDate:to,source:"all",attribution:"publish"}})
  const data=object(response.data), result=new Map<string,Amount>()
  if(response.status!==200||!Array.isArray(data.dailyData))return {result,complete:false}
  for(const raw of data.dailyData){
    const row=object(raw)
    if(typeof row.date!=="string"||row.date<from||row.date>to||result.has(row.date))throw Error("Unexpected publication day")
    result.set(row.date,count(row.postCount))
  }
  const total=data.totals?count(object(data.totals).postCount):null
  return {result,complete:total!==null&&total===(result.size?sum([...result.values()]):0)}
}

// A current count is not evidence of past follower growth.
async function audience(client:Client,scope:AccountScope){
  const {data}=await client.request({method:"GET",path:"accounts/follower-stats",query:{accountIds:scope.account}})
  const rows=object(data).accounts
  if(!Array.isArray(rows)||rows.length!==1)return null
  const row=object(rows[0])
  if(row._id!==scope.account||row.platform!==scope.channel||row.isActive!==true)return null
  return count(row.currentFollowers)
}

// Native Page activity can be available long before any imported post history.
// Never combine it with post-level counts for the same account and day.
async function facebook(client:Client,scope:AccountScope,from:string,to:string) {
  const view=new Map<string,Amount>(),engagement=new Map<string,Amount>(),followers=new Map<string,Amount>()
  const metrics={page_media_view:view,page_post_engagements:engagement,page_follows:followers}
  for(let start=shift(from,-1);start<=to;start=shift(start,88)){
    const end=shift(start,87)<to?shift(start,87):to
    const response=await client.request({method:"GET",path:"analytics/facebook/page-insights",
      query:{accountId:scope.account,fromDate:start,toDate:end,metricType:"time_series",metrics:Object.keys(metrics).join(",")}})
    const data=object(response.data)
    if(response.status!==200||data.success!==true||data.accountId!==scope.account||data.platform!=="facebook"||
        data.metricType!=="time_series")throw Error("Invalid page scope")
    const returned=object(data.metrics)
    for(const [name,map] of Object.entries(metrics)){
      if(!returned[name])continue
      const points=object(returned[name]).values
      if(!Array.isArray(points))continue
      for(const p of points){
        const row=object(p)
        if(typeof row.date!=="string"||row.date<start||row.date>end||map.has(row.date))throw Error("Unexpected Page day")
        map.set(row.date,count(row.value))
      }
    }
  }
  return {view,engagement,followers}
}

// Instagram account insights don't report views or interactions as a time series.
// Read the actual day of each interaction, including those on older posts.
async function instagram(client:Client,scope:AccountScope,from:string,to:string) {
  const view=new Map<string,Amount>(),engagement=new Map<string,Amount>(),followers=new Map<string,Amount>()
  for(let start=shift(from,-1);start<=to;start=shift(start,92)){
    const end=shift(start,91)<to?shift(start,91):to
    const query={accountId:scope.account,fromDate:start,toDate:end,granularity:"day",groupBy:"account",attribution:"received",limit:"100"}
    const response=await client.request({method:"GET",path:"metrics/accounts",query})
    const data=object(response.data)
    if(response.status!==200||!Array.isArray(data.data)||object(data.pagination).hasMore!==false)throw Error("Incomplete response")
    for(const raw of data.data){
      const row=object(raw)
      if(row.accountId!==scope.account||row.platform!==scope.channel||row.profileId!==scope.profile||
          typeof row.date!=="string"||row.date<start||row.date>end||view.has(row.date))throw Error("Metrics outside scope")
      const m=object(row.metrics)
      view.set(row.date,count(m.views))
      engagement.set(row.date,sum([count(m.likes),count(m.comments),count(m.shares)]))
      followers.set(row.date,count(m.followers))
    }
  }
  return {view,engagement,followers}
}

export async function readSeries(client:Client, scope:AccountScope, from:string, to:string):Promise<Series>{
  const read=scope.channel==="facebook"?facebook:instagram
  const [metrics,published,currentFollowers]=await Promise.all([
    read(client,scope,from,to),publications(client,scope,from,to).catch(()=>({result:new Map<string,Amount>(),complete:false})),
    audience(client,scope).catch(()=>null)
  ])
  const points=Array.from({length:days(from,to)},(_,i):Point=>{
    const date=shift(from,i),current=metrics.followers.get(date),previous=metrics.followers.get(shift(date,-1))
    // A period total alone cannot establish that a page already existed on
    // a missing day. An explicit zero in dailyData always survives.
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
