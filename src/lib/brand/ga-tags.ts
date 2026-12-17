import {loadBuffer} from "cheerio"
import {homepage,readHomepage} from "../preview/website"
import {brandWebsite} from "./website"

// These are hints for a user's choice, never proof of access or of data collection.
function loaderId(src:unknown){
  if(typeof src!=="string"||src.length>2048)return
  try{
    const u=new URL(src.startsWith("//")?"https:"+src:src)
    if(u.protocol!=="https:"||u.port||u.username||u.password||
       !["www.googletagmanager.com","googletagmanager.com"].includes(u.hostname)||u.pathname!=="/gtag/js")return
    const ids=u.searchParams.getAll("id")
    if(ids.length===1&&/^G-[A-Z0-9]{10}$/i.test(ids[0]!))return ids[0]!.toUpperCase()
  }catch{/* Malformed URL in public HTML. */}
}

// Ignore JS comments and string literals, including examples quoted in scripts.
// A bare ID, a GTM container or an event's send_to field is not a configuration.
function inlineConfig(source:string,ids:Set<string>){
  if(!source.includes("gtag"))return
  const token=/\/\/[^\r\n]*|<!--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(["'\x60])(?:\\[\s\S]|(?!\1)[^\\])*(?:\1|$)|(?<![\w$.])(?:window\.)?gtag\s*\(\s*(?:'config'|"config")\s*,\s*(["'])([Gg]-[A-Za-z0-9]{10})\2\s*[,)]/g
  for(const part of source.matchAll(token))if(part[3])ids.add(part[3].toUpperCase())
}

function json(source:string):unknown{
  try{return JSON.parse(source)}catch{return null}
}

function nextScript(src:unknown,props:unknown,ids:Set<string>){
  if(!props||typeof props!=="object")return
  if(src){
    const id=loaderId(src)
    if(id)ids.add(id)
  }else if("children" in props&&typeof props.children==="string")inlineConfig(props.children,ids)
}

// next/script afterInteractive is serialized in React's flight payload. Only
// inspect component properties, not arbitrary article text or serialized HTML.
function nextComponents(value:unknown,ids:Set<string>,depth=0){
  if(depth>64||!value||typeof value!=="object")return
  if(Array.isArray(value)&&value[0]==="$"&&typeof value[1]==="string"&&value[1].startsWith("$")){
    const props=value[3]
    if(props&&typeof props==="object"&&["afterInteractive","beforeInteractive","lazyOnload"].includes(props.strategy))
      nextScript(props.src,props,ids)
  }
  for(const child of Object.values(value))nextComponents(child,ids,depth+1)
}

export function parseGATags(html:Buffer):string[]{
  const ids=new Set<string>(),chunks:string[]=[]
  const $=loadBuffer(html,{encoding:{defaultEncoding:"utf-8"}})
  $("template,noscript").remove()
  $("script").each((_,el)=>{
    const script=$(el),type=script.attr("type")?.split(";")[0]?.trim().toLowerCase()
    if(script.is("[nomodule]")||type&&!/^(?:(?:text|application)\/(?:java|ecma)script|module)$/.test(type))return
    const src=script.attr("src")
    if(src!==undefined){
      const id=loaderId(src)
      if(id)ids.add(id)
      return
    }
    const source=script.text().trim()
    const next=/^(?:self\.__next_([fs])|\(self\.__next_([fs])=self\.__next_\2\|\|\[\]\))\.push\((\[[\s\S]*\])\);?$/.exec(source)
    if(!next){inlineConfig(source,ids);return}
    const data=json(next[3]!)
    if(!Array.isArray(data))return
    if((next[1]||next[2])==="s")nextScript(data[0],data[1],ids)
    else if(data[0]===1&&typeof data[1]==="string")chunks.push(data[1])
  })
  for(const record of chunks.join("").split("\n")){
    if(!record.includes("gtag")&&!record.includes("googletagmanager.com"))continue
    nextComponents(json(record.replace(/^[\da-f]+:/i,"")),ids)
  }
  return ids.size<=32?[...ids]:[]
}

// Only the IDs are retained. Don't cache HTML, credentials or user-supplied paths.
const pending=new Map<string,Promise<string[]>>()
const cache=new Map<string,{ids:string[];expires:number}>()
export async function detectGATags(website:string):Promise<string[]>{
  try{
    const address=brandWebsite(website)
    if(!address)return []
    const target=homepage(new URL(address).origin).href
    const cached=cache.get(target)
    if(cached&&cached.expires>Date.now())return [...cached.ids]
    const existing=pending.get(target)
    if(existing)return [...await existing]
    if(pending.size>=4)return []
    const task=readHomepage(target,3500).then(({html})=>parseGATags(html)).catch(()=>[])
    pending.set(target,task)
    try{
      const ids=await task
      if(cache.size>=256)cache.delete(cache.keys().next().value!)
      cache.set(target,{ids,expires:Date.now()+(ids.length?300_000:30_000)})
      return [...ids]
    }finally{pending.delete(target)}
  }catch{return []}
}
