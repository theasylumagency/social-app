import {createHash} from "node:crypto"
import {brandWebsite} from "./website"

export type Client = {clientId:string; clientSecret:string; redirectUri:string}
export type Stream = {property:string; stream:string; name:string; host:string; measurementId?:string}
export type Stats = {
  sessions:number|null; social:number|null; engaged:number|null; leads:number|null; purchases:number|null; partial:boolean
}

export class GAError extends Error {
  constructor(readonly kind:"access"|"temporary"|"setup"){
    super("GA4 "+kind)
  }
}

const scope="https://www.googleapis.com/auth/analytics.readonly"
const admin="https://analyticsadmin.googleapis.com/v1beta/"
const data="https://analyticsdata.googleapis.com/v1beta/"
const id=/^[1-9][0-9]{0,19}$/
type ObjectData=Record<string,unknown>
const obj=(value:unknown):ObjectData=>typeof value==="object"&&value!==null&&!Array.isArray(value)?value as ObjectData:{}
const rows=(value:unknown)=>Array.isArray(value)?value.map(obj):[]
const str=(value:unknown)=>typeof value==="string"?value:""

function failure(status:number,body:ObjectData){
  const error=obj(body.error)
  const reasons=[body.error,error.status,...rows(error.details).map(d=>d.reason),...rows(error.errors).map(d=>d.reason)]
  const has=(...codes:string[])=>codes.some(code=>reasons.includes(code))
  if(status===429||status===408||status>=500||has("temporarily_unavailable","RESOURCE_EXHAUSTED","RATE_LIMIT_EXCEEDED","rateLimitExceeded","userRateLimitExceeded","quotaExceeded"))
    return new GAError("temporary")
  if(has("SERVICE_DISABLED","accessNotConfigured","invalid_client","invalid_scope","unauthorized_client"))return new GAError("setup")
  if([401,403,404].includes(status)||has("invalid_grant","access_denied","invalid_token"))return new GAError("access")
  return new GAError("setup")
}

// No Google error bodies, request parameters, access tokens or redirect targets
// should escape this boundary. A single page of account discovery may span calls.
async function request(url:string,init:RequestInit,deadline?:AbortSignal):Promise<ObjectData>{
  const timeout=AbortSignal.timeout(6500)
  const signal=deadline?AbortSignal.any([deadline,timeout]):timeout
  try{
    const res=await fetch(url,{...init,signal,redirect:"error",cache:"no-store"})
    const reader=res.body?.getReader()
    if(!reader)throw failure(res.status,{})
    const chunks:Uint8Array[]=[]
    let size=0
    for(;;){
      const part=await reader.read()
      if(part.done)break
      size+=part.value.byteLength
      if(size>2*1024*1024){
        void reader.cancel().catch(()=>{})
        throw new GAError("temporary")
      }
      chunks.push(part.value)
    }
    let json:unknown
    try{json=JSON.parse(Buffer.concat(chunks).toString("utf8"))}
    catch{throw res.ok?new GAError("temporary"):failure(res.status,{})}
    if(!res.ok)throw failure(res.status,obj(json))
    if(!json||typeof json!=="object"||Array.isArray(json)||obj(json).error)throw new GAError("temporary")
    return obj(json)
  }catch(e){
    if(e instanceof GAError)throw e
    throw new GAError("temporary")
  }
}

function checkClient(client:Client,verifier?:string){
  if(!client.clientId||!client.clientSecret||!client.redirectUri||
      (verifier!==undefined&&!/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier)))throw new GAError("setup")
}
export function googleUrl(client:Client,state:string,verifier:string):string{
  checkClient(client,verifier)
  if(!state)throw new GAError("setup")
  const params=new URLSearchParams({
    client_id:client.clientId,redirect_uri:client.redirectUri,response_type:"code",scope,
    access_type:"offline",prompt:"select_account consent",state,code_challenge_method:"S256",
    code_challenge:createHash("sha256").update(verifier,"ascii").digest("base64url")
  })
  return "https://accounts.google.com/o/oauth2/v2/auth?"+params
}

async function tokenRequest(client:Client,params:Record<string,string>){
  const json=await request("https://oauth2.googleapis.com/token",{
    method:"POST",body:new URLSearchParams({client_id:client.clientId,client_secret:client.clientSecret,...params})
  })
  // Google may omit the unchanged scope on a refresh.
  if(params.grant_type==="authorization_code"||json.scope!==undefined){
    const scopes=str(json.scope).split(/\s+/)
    if(!scopes.includes(scope)||scopes.some(s=>s.startsWith("https://www.googleapis.com/auth/analytics")&&s!==scope))
      throw new GAError("access")
  }
  const access=str(json.access_token)
  if(!access||/\s/.test(access)||(json.token_type&&str(json.token_type).toLowerCase()!=="bearer"))throw new GAError("access")
  return {access,refresh:str(json.refresh_token)}
}

export async function exchange(client:Client,code:string,verifier:string):Promise<{refresh:string;access:string}>{
  checkClient(client,verifier)
  if(!code)throw new GAError("access")
  const tokens=await tokenRequest(client,{grant_type:"authorization_code",code,code_verifier:verifier,redirect_uri:client.redirectUri})
  if(!tokens.refresh||/\s/.test(tokens.refresh))throw new GAError("access")
  return tokens
}
export async function refresh(client:Client,token:string):Promise<string>{
  checkClient(client)
  if(!token)throw new GAError("access")
  return (await tokenRequest(client,{grant_type:"refresh_token",refresh_token:token})).access
}

function hostname(raw:string){
  const address=brandWebsite(raw)
  return address?new URL(address).hostname.replace(/^www\./,""):""
}
function authorization(access:string){
  if(!access||/\s/.test(access))throw new GAError("access")
  return {Authorization:"Bearer "+access}
}
function pageToken(value:unknown){
  if(value===undefined)return ""
  if(typeof value!=="string"||value.length>4096)throw new GAError("temporary")
  return value
}
function cursor(page:string){
  if(!page)return {token:"",offset:0}
  try{
    if(page.length>8192)throw new GAError("access")
    const {token,offset}=obj(JSON.parse(Buffer.from(page,"base64url").toString("utf8")))
    if(typeof token==="string"&&typeof offset==="number"&&Number.isSafeInteger(offset)&&offset>=0)
      return {token:pageToken(token),offset}
  }catch{}
  throw new GAError("access")
}

function readStream(item:ObjectData,property:string,domain:string):Stream|null{
  if(item.type!=="WEB_DATA_STREAM")return null
  const [,parent,stream]=/^properties\/(\d+)\/dataStreams\/(\d+)$/.exec(str(item.name))??[]
  const web=obj(item.webStreamData)
  if(!domain||parent!==property||!stream||!id.test(stream)||hostname(str(web.defaultUri))!==domain)return null
  const title=str(item.displayName).trim()
  const name=title&&!/[\p{Cc}\\/@?#]/u.test(title)?title.slice(0,100):domain
  const measurementId=str(web.measurementId).toUpperCase()
  return {property,stream,name,host:domain,...(/^G-[A-Z0-9]{10}$/.test(measurementId)?{measurementId}:{})}
}

// Recheck only the saved, confirmed resource. Never accept a URL or a stream
// identifier supplied by the browser here.
export async function readLinkedStream(access:string,saved:Stream):Promise<Stream>{
  const {property,stream,host}=saved
  if(!id.test(property)||!id.test(stream)||!host)throw new GAError("access")
  const item=await request(admin+"properties/"+property+"/dataStreams/"+stream,{headers:authorization(access)})
  const parsed=readStream(item,property,host)
  if(!parsed||parsed.stream!==stream)throw new GAError("access")
  return parsed
}

// Only expose matching web streams, never another agency customer's property
// or a URL path. An empty defaultUri provides no evidence of a domain match.
export async function listStreams(access:string,host:string,page=""):Promise<{items:Stream[];next:string}>{
  const domain=hostname(host)
  if(!domain)throw new GAError("setup")
  const {token,offset}=cursor(page)
  const deadline=AbortSignal.timeout(14000)
  const headers=authorization(access)
  const read=(path:string,size:number,token:string)=>{
    const params=new URLSearchParams({pageSize:String(size)})
    if(token)params.set("pageToken",token)
    return request(admin+path+"?"+params,{headers},deadline)
  }
  const summary=await read("accountSummaries",20,token)
  const props=new Map<string,boolean>()
  for(const account of rows(summary.accountSummaries)){
    for(const item of rows(account.propertySummaries)){
      const property=/^properties\/([1-9][0-9]{0,19})$/.exec(str(item.property))?.[1]
      if(property)props.set(property,str(item.displayName).toLowerCase().includes(domain))
    }
  }
  // One account summary can include hundreds of properties. Page those too,
  // prioritising likely matches and keeping at most three lookups in flight.
  const keys=[...props.keys()].sort((a,b)=>Number(props.get(b))-Number(props.get(a))||a.localeCompare(b))
  const batch=keys.slice(offset,offset+12)
  const output=new Map<string,Stream>()
  let denied=0
  async function find(property:string){
    const path="properties/"+property+"/dataStreams"
    let token=""
    for(let pass=0;pass<3;pass++){
      let response:ObjectData
      try{response=await read(path,200,token)}
      catch(e){
        if(!(e instanceof GAError)||e.kind!=="access")throw e
        denied++
        return
      }
      for(const item of rows(response.dataStreams)){
        const parsed=readStream(item,property,domain)
        if(parsed)output.set(property+"/"+parsed.stream,parsed)
      }
      token=pageToken(response.nextPageToken)
      if(!token)return
    }
    throw new GAError("temporary")
  }
  for(let i=0;i<batch.length;i+=3)await Promise.all(batch.slice(i,i+3).map(find))
  if(batch.length&&denied===batch.length)throw new GAError("access")
  const nextCursor=offset+batch.length<keys.length?{token,offset:offset+batch.length}:{token:pageToken(summary.nextPageToken),offset:0}
  const next=nextCursor.token||nextCursor.offset?Buffer.from(JSON.stringify(nextCursor)).toString("base64url"):""
  return {items:[...output.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.stream.localeCompare(b.stream)),next}
}

function complete(result:ObjectData){
  const m=obj(result.metadata)
  const count=rows(result.rows).length
  return !m.subjectToThresholding&&!m.dataLossFromOtherRow&&!rows(m.samplingMetadatas).length&&
    !rows(obj(m.schemaRestrictionResponse).activeMetricRestrictions).length&&
    (result.rowCount===undefined||result.rowCount===count)
}
function metric(row:ObjectData,index:number):number|null{
  const value=str(rows(row.metricValues)[index]?.value)
  return /^\d+$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null
}
function validDate(s:string){
  return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s
}
// Totals include all traffic to the selected stream on this host. Compute
// sessions without grouping by event: summing per-event sessions double counts.
export async function report(access:string,stream:Stream,from:string,to:string):Promise<Stats>{
  const domain=hostname(stream.host)
  if(!domain||!id.test(stream.property)||!id.test(stream.stream)||!validDate(from)||!validDate(to)||from>to)
    throw new GAError("setup")
  const url=data+"properties/"+stream.property+":runReport"
  const filters=[
    {filter:{fieldName:"streamId",stringFilter:{matchType:"EXACT",value:stream.stream}}},
    {filter:{fieldName:"hostName",inListFilter:{values:[domain,"www."+domain],caseSensitive:false}}}
  ]
  const events=["generate_lead","purchase"]
  function query(kind:"totals"|"actions"|"social"){
    const expressions=[...filters]
    const eventCounts=kind==="actions"
    if(eventCounts)expressions.push({filter:{fieldName:"eventName",inListFilter:{values:events,caseSensitive:true}}})
    // Session channel, not the user's first acquisition or an event attribution.
    if(kind==="social")expressions.push({filter:{fieldName:"sessionDefaultChannelGroup",
      inListFilter:{values:["Organic Social","Paid Social"],caseSensitive:true}}})
    const body={
      dateRanges:[{startDate:from,endDate:to}],
      dimensions:eventCounts?[{name:"eventName"}]:[],
      metrics:(eventCounts?["eventCount"]:kind==="social"?["sessions"]:["sessions","engagedSessions"]).map(name=>({name})),
      dimensionFilter:{andGroup:{expressions}},limit:eventCounts?"2":"1"
    }
    return request(url,{method:"POST",headers:{...authorization(access),"Content-Type":"application/json"},body:JSON.stringify(body)})
  }
  const [totals,actions,channels]=await Promise.all([query("totals"),query("actions"),query("social")])
  const single=(result:ObjectData)=>{
    const values=rows(result.rows)
    return complete(result)&&values.length===1?values[0]:undefined
  }
  const row=single(totals),channel=single(channels)
  const sessions=row?metric(row,0):null
  const engaged=row?metric(row,1):null
  const social=channel?metric(channel,0):null
  const observed=(name:string)=>{
    if(!complete(actions))return null
    const matches=rows(actions.rows).filter(r=>rows(r.dimensionValues)[0]?.value===name)
    // An event never observed may not be instrumented on this site.
    return matches.length===1?metric(matches[0]!,0)||null:null
  }
  const leads=observed("generate_lead"),purchases=observed("purchase")
  return {sessions,social,engaged,leads,purchases,partial:[sessions,social,engaged,leads,purchases].includes(null)}
}
