import { resolve4 } from "node:dns/promises"
import { isIP, BlockList } from "node:net"
import { request } from "node:https"
import { loadBuffer } from "cheerio"

// Read only the public HTTPS home page. No provider tokens, LLM calls or subresources.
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

async function readSite(url:URL,signal:AbortSignal) {
  const ips=await resolve4(url.hostname)
  signal.throwIfAborted()
  if(!ips.length||!ips.every(publicIPv4)) throw Error("unavailable")
  // Pin the checked address. Host/SNI still use the original DNS name for HTTPS.
  return new Promise<Buffer|URL>((resolve,reject)=>{
    const req=request(url,{signal,agent:false,family:4,lookup:(_host,_opts,done)=>done(null,ips[0]!,4),
      headers:{"User-Agent":"UNDA Business Preview/1.0 (+https://unda.pro/privacy)",Accept:"text/html","Accept-Encoding":"identity"}
    },res=>{
      const stop=()=>{res.destroy();reject(Error("unavailable"))}
      const code=res.statusCode??0
      if([301,302,303,307,308].includes(code)&&res.headers.location){
        try {
          const next=new URL(res.headers.location,url)
          if(next.protocol!=="https:"||next.port||next.username||next.password||next.search||domainOf(next)!==domainOf(url)||
             !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(next.pathname)) return stop()
          res.destroy();resolve(next)
        } catch {stop()}
        return
      }
      if(code!==200||!/^text\/html\b/i.test(res.headers["content-type"]??""))return stop()
      const chunks:Buffer[]=[]
      let size=0
      res.on("data",(b:Buffer)=>{size+=b.length;if(size>1_500_000)return stop();chunks.push(b)})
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
  const $=loadBuffer(html,{encoding:{defaultEncoding:"utf-8"}})
  $("script,style,noscript,template,svg,nav,dialog,[hidden]").remove()
  const clean=(s:string|undefined,n=240)=>(s??"").replace(/\s+/g," ").trim().slice(0,n)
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
