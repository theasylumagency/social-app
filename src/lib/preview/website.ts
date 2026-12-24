import { resolve4 } from "node:dns/promises"
import { isIP, BlockList } from "node:net"
import { request } from "node:https"
import { load, loadBuffer, type CheerioAPI } from "cheerio"
import sharp from "sharp"

// Pinned public HTTPS only. Optional review artwork uses the same guard; no cookies or scripts.
const blocked = new BlockList()
for(const [net, bits] of [
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],
  ["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],
  ["192.88.99.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],
  ["203.0.113.0",24],["224.0.0.0",3],
] as const) blocked.addSubnet(net,bits)
export function publicIPv4(ip:string) { return isIP(ip)===4 && !blocked.check(ip) }

export function homepage(input:string) {
  const text=input.trim()
  if(!text || text.length>260 || /[\s\\@?#]/.test(text)) throw Error("invalid")
  const u=new URL(/^https?:\/\//i.test(text)?text:"https://"+text)
  const host=u.hostname.toLowerCase()
  if(!["http:","https:"].includes(u.protocol) || u.port || u.username || u.password || isIP(host)
    || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/.test(host)
    || /\.(?:local|localhost|internal|test|invalid|example|onion|arpa)$/.test(host)) throw Error("invalid")
  return new URL("https://"+host+"/")
}

const domainOf=(u:URL)=>u.hostname.replace(/^www\./,"")
export function domain(input:string){return domainOf(homepage(input))}

async function readSite(url:URL,signal:AbortSignal,artwork=false) {
  const ips=await resolve4(url.hostname)
  signal.throwIfAborted()
  if(!ips.length||!ips.every(publicIPv4)) throw Error("unavailable")
  // Pin the checked address. Host/SNI still use the original DNS name for HTTPS.
  return new Promise<Buffer|URL>((resolve,reject)=>{
    const req=request(url,{signal,agent:false,family:4,lookup:(_host,_opts,done)=>done(null,ips[0]!,4),
      headers:{"User-Agent":"UNDA Business Preview/1.0 (+https://unda.pro/privacy)",Accept:artwork?"image/jpeg,image/png,image/webp,image/svg+xml":"text/html","Accept-Encoding":"identity"}
    },res=>{
      const stop=()=>{res.destroy();reject(Error("unavailable"))}
      const code=res.statusCode??0
      if(!artwork&&[301,302,303,307,308].includes(code)&&res.headers.location){
        try {
          const next=new URL(res.headers.location,url)
          if(next.protocol!=="https:"||next.port||next.username||next.password||next.search||domainOf(next)!==domainOf(url)||
             !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(next.pathname)) return stop()
          res.destroy();resolve(next)
        } catch {stop()}
        return
      }
      const mime=(res.headers["content-type"]??"").split(";")[0]!.trim().toLowerCase()
      if(code!==200||(artwork?!["image/png","image/jpeg","image/webp","image/svg+xml"].includes(mime):mime!=="text/html"))return stop()
      const chunks:Buffer[]=[]
      let size=0
      res.on("data",(b:Buffer)=>{size+=b.length;if(size>(artwork?900_000:1_500_000))return stop();chunks.push(b)})
      res.on("end",()=>resolve(Buffer.concat(chunks)))
      res.on("error",reject)
      res.on("aborted",()=>reject(Error("incomplete")))
    })
    req.on("error",reject)
    req.end()
  })
}

export type Snapshot={url:string;name:string;description:string;topics:string[];contact:boolean}
export function summarize(html:Buffer, url:string):Snapshot{
  return summarizePage(loadBuffer(html,{encoding:{defaultEncoding:"utf-8"}}),url)
}
function summarizePage($:CheerioAPI,url:string):Snapshot{
  $("script,style,noscript,template,svg,nav,dialog,[hidden]").remove()
  // text() concatenates the two sides of a line break. Keep authored line/word
  // boundaries before reducing whitespace, without adding gaps before punctuation.
  $("br").replaceWith(" ")
  $("h1 span,h2 span,main p span,article p span").each((_i,node)=>{$(node).before(" ").after(" ")})
  const clean=(s:string|undefined,n=240)=>(s??"").replace(/\s+/g," ").replace(/ +([.,!?;:…»])/gu,"$1").trim().slice(0,n)
  const name=clean($('meta[property="og:site_name"]').attr("content")||$("title").first().text()||$("h1").first().text(),112)
  const desc=clean($('meta[name="description"],meta[property="og:description"]').first().attr("content")||
    $("main p,article p").toArray().map(p=>clean($(p).text())).find(t=>t.length>=40))
  const topics=[...new Set($("h1,h2").slice(0,18).toArray().map(h=>clean($(h).text(),105))
    .filter(t=>t.length>3&&t!==name&&t!==desc))].slice(0,4)
  if(!name||/captcha|access denied|just a moment|checking your browser|404 not found|attention required/i.test(name)||
     (desc.length<20&&topics.length<2)) throw Error("insufficient")
  return {url,name,description:desc,topics,contact:$('a[href^="tel:"],a[href^="mailto:"]').length>0}
}

// Both preview and tag discovery use this same public-only, pinned transport.
// A single deadline covers DNS and the entire redirect chain.
export async function readHomepage(input:string,timeoutMs=8500){
  let url=homepage(input)
  const controller=new AbortController()
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    const deadline=new Promise<never>((_ok,no)=>{timer=setTimeout(()=>{controller.abort();no(Error("timeout"))},timeoutMs)})
    for(let hop=0;hop<=3;hop++){
      const result=await Promise.race([readSite(url,controller.signal),deadline])
      if(Buffer.isBuffer(result))return {html:result,url:url.href}
      url=result
    }
    throw Error("redirects")
  }finally{clearTimeout(timer)}
}

const loading=new Map<string,Promise<Snapshot>>()
export function inspect(input:string){
  const key=domain(input)
  const existing=loading.get(key)
  if(existing)return existing
  if(loading.size>=5)throw Error("busy")
  const task=readHomepage(input).then(({html,url})=>summarize(html,url)).finally(()=>loading.delete(key))
  loading.set(key,task)
  return task
}

// Only draw basic icon geometry. The submitted SVG itself is never rendered,
// and external references, resource loaders, fonts and styles cannot survive.
function simpleIcon(bytes:Buffer) {
  if (bytes.length>24_000) return null
  const source=bytes.toString("utf8")
  if(!/^\s*(?:<\?xml[^?]*\?>\s*)?<svg\b/i.test(source)||/<[!?](?!\?xml)|&/i.test(source))return null
  const $=load(source,{xml:true})
  const svg=$("svg").first()
  const view=svg.attr("viewBox")??("0 0 "+svg.attr("width")+" "+svg.attr("height"))
  const coords=view.trim().split(/[\s,]+/).map(Number)
  if(coords.length!==4||!coords.every(n=>Number.isFinite(n)&&Math.abs(n)<=8192)||coords[2]!<1||coords[3]!<1)return null
  const shapes=svg.children().toArray()
  if(!shapes.length||shapes.length>64)return null
  const paths:string[]=[]
  for(const shape of shapes){
    if(!["rect","path","circle","ellipse","polygon","polyline","line"].includes(shape.name)||shape.children.length)return null
    const attrs:string[]=[]
    for(const [key,value] of Object.entries(shape.attribs)){
      if(key==="fill"||key==="stroke"){
        if(!/^(?:#[0-9a-f]{3,8}|[a-z]{1,22})$/i.test(value))return null
      }else if(key==="d"){
        if(!/^[a-z0-9., +\-]+$/i.test(value))return null
      }else if(!/^(?:stroke-width|x[12]?|y[12]?|c[xy]|r[xy]?|points|width|height)$/.test(key)||!/^[0-9., +\-]+$/.test(value))return null
      attrs.push(key+'="'+value+'"')
    }
    paths.push("<"+shape.name+" "+attrs.join(" ")+"/>")
  }
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="'+coords.join(" ")+'">'+paths.join("")+'</svg>')
}

async function imagePreview(home:URL,raw:string|undefined,icon:boolean):Promise<string|null>{
  if(!raw||raw.length>360||/[?#\\@%]|[\u0000-\u001f]/.test(raw))return null
  const url=new URL(raw,home)
  if(url.origin!==home.origin||url.username||url.password||!/^\/[a-zA-Z0-9._/-]+\.(?:webp|png|jpe?g|svg)$/i.test(url.pathname))return null
  if(/\.svg$/i.test(url.pathname)&&!icon)return null
  const controller=new AbortController()
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    const timeout=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error("timeout"))},2500)})
    const bytes=await Promise.race([readSite(url,controller.signal,true),timeout])
    if(!Buffer.isBuffer(bytes))return null
    // Check raster signatures before invoking the decoder. Never feed it a raw SVG.
    const bitmap=bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"))||
      bytes.subarray(0,3).equals(Buffer.from([255,216,255]))||
      (bytes.toString("ascii",0,4)==="RIFF"&&bytes.toString("ascii",8,12)==="WEBP")
    const input=bitmap?bytes:icon?simpleIcon(bytes):null
    if(!input)return null
    const size=icon?64:480
    const image=await sharp(input,{limitInputPixels:10_000_000,failOn:"warning"}).rotate()
      .resize({width:size,height:icon?size:330,fit:"inside",withoutEnlargement:true})
      .webp({quality:76}).timeout({seconds:2}).toBuffer()
    return image.length>100_000?null:"data:image/webp;base64,"+image.toString("base64")
  }finally{clearTimeout(timer)}
}

export type HomepageCard={site:Snapshot;title:string;icon:string|null;image:string|null;context?:string}
export async function homepageCard(input:string):Promise<HomepageCard>{
  const {html,url}=await readHomepage(input),home=new URL(url)
  const $=loadBuffer(html,{encoding:{defaultEncoding:"utf-8"}})
  const site=summarizePage($,url)
  const title=$("title").first().text().replace(/\s+/g," ").trim().slice(0,140)||site.name
  const logo=$('link[rel~="apple-touch-icon"],link[rel~="icon"]').first().attr("href")||
    $('header img[alt*="logo" i],header img[src*="logo" i]').first().attr("src")
  const photo=$('meta[property="og:image"],meta[name="twitter:image"]').first().attr("content")||
    $("main img[src],article img[src]").first().attr("src")
  const [icon,image]=await Promise.all([imagePreview(home,logo,true).catch(()=>null),imagePreview(home,photo,false).catch(()=>null)])
  // A few public paragraphs from the same pinned response can explain an
  // ambiguous title. These are not saved in Snapshot or returned as page HTML.
  const context=$("main p, article p, main h3").slice(0,24).toArray()
    .map(node=>$(node).text().replace(/\s+/g," ").trim())
    .filter(line=>line.length>=16&&!/@|https?:|\d{7}/i.test(line))
    .join("\n").slice(0,2000)
  return {site,title,icon,image,context}
}
