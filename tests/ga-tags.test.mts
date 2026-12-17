import assert from "node:assert/strict"
import dns from "node:dns/promises"
import {EventEmitter} from "node:events"
import https from "node:https"
import {syncBuiltinESMExports} from "node:module"
import {Readable} from "node:stream"
import test from "node:test"
import {detectGATags,parseGATags} from "../src/lib/brand/ga-tags"
import {readHomepage} from "../src/lib/preview/website"

const id="G-ABCDEF1234",other="G-1234567890"
const src="https://www.googletagmanager.com/gtag/js?id="+id
const parse=(s:string)=>parseGATags(Buffer.from(s))
const script=(s:string)=>"<script>"+s+"</script>"
const config="gtag('config', '"+id+"')"
const loader='<script async src="'+src+'"></script>'
const flight=(s:string)=>script("self.__next_f.push("+JSON.stringify([1,s])+")")

test("tag detection deduplicates genuine Google scripts, preserves ambiguity and never executes code",()=>{
  assert.deepEqual(parse(loader),[id])
  assert.deepEqual(parse('<script src="//googletagmanager.com/gtag/js?l=custom&amp;id=g-abcdef1234"></script>'),[id])
  assert.deepEqual(parse(script(config)),[id])
  assert.deepEqual(parse(loader+script(config+";\n  window.gtag( \"config\",\n'"+other+"', {send_page_view:false});throw Error()")),[id,other])
  assert.deepEqual(parse(script("/* old "+config+" */ gtag('config','"+other+"');")),[other])
})

test("inactive snippets, unrelated strings, comments and non-GA destinations are not evidence",()=>{
  for(const s of [
    "<p>"+config+"</p>", "<!-- "+loader+" -->","<template>"+loader+"</template>","<noscript>"+loader+"</noscript>",
    '<link rel="preload" as="script" href="'+src+'">',
    '<script type="application/ld+json">'+JSON.stringify({name:config})+'</script>',
    '<script type="text/plain">'+config+'</script>',
    script("const snippet = "+JSON.stringify(config)+";"),
    script("// "+config+"\n /* "+config+" */"),script("const s = "+String.fromCharCode(96)+config+String.fromCharCode(96)),
    script("x.gtag('config', '"+id+"'); othergtag('config', '"+id+"');"),
    script("gtag('event','purchase',{ send_to:'"+id+"' })"),
    script("gtag('config','"+id+"' + 'X');"),script("gtag('config','UA-12345678-1');"),
    script("gtag('config','G-123');"),script("gtag('config','AW-1234567890');"),
    loader.replace(id,"GTM-23456789"),loader.replace(id,"GT-ABCDEFGH"),loader.replace(id,id+"X"),
    loader.replace(".com/",".com.example.org/"),loader.replace(".com/",".com@other.org/"),
    loader.replace("/gtag/js","/gtm.js"),loader.replace("https:","http:"),loader.replace(id,id+"&id="+other)
  ])assert.deepEqual(parse(s),[],s)
})

test("Next Script survives escaped and split flight records, without trusting arbitrary hydration text",()=>{
  const cmp=(props:unknown)=>["$","$L5",null,props]
  const record="7:"+JSON.stringify({children:[
    cmp({src,strategy:"afterInteractive"}),
    cmp({id:"google-analytics",strategy:"afterInteractive",children:"\n  "+config+";\n"}),
    cmp({id:"second",strategy:"afterInteractive",children:"gtag('config','"+other+"');"}),
    cmp({text:"gtag('config','G-1111111111')"}),
    ["$","div",null,{children:"gtag('config','G-2222222222')"}]
  ]})+"\n"
  const split=record.indexOf("googletag")+5
  assert.deepEqual(parse(flight(record.slice(0,split))+flight(record.slice(split))),[id,other])
  assert.deepEqual(parse(flight("1:"+JSON.stringify(cmp({children:config,strategy:"afterInteractive"}))+"\n")),[id])
  assert.deepEqual(parse(flight("2:"+JSON.stringify(cmp({src,strategy:"afterInteractive"}))+"\n")),[id])
  assert.deepEqual(parse(script("(self.__next_s=self.__next_s||[]).push("+JSON.stringify([src,{}])+")")),[id])
  assert.deepEqual(parse(script("self.__next_s.push("+JSON.stringify([0,{children:config}])+")")),[id])
  assert.deepEqual(parse(flight("no valid JSON "+config+"\n")+script("self.__next_f.push([1,invalid])")),[])
})

test("only pinned public HTTPS homepages are read; redirects, duplicates and failures stay bounded",async t=>{
  const requests:string[]=[],addresses:string[]=[]
  const optsSeen: https.RequestOptions[]=[]
  const ip="1.1.1.1"
  t.mock.method(dns,"resolve4",async (host:string)=>{
    addresses.push(host)
    if(host==="mixed.example.org")return [ip,"127.0.0.1"]
    if(host==="broken.example.org")throw Error("private resolver detail")
    if(host==="slow.example.org")return new Promise(()=>{})
    return [ip]
  })
  t.mock.method(https,"request",(url:URL,options:https.RequestOptions,respond:(res:Readable)=>void)=>{
    requests.push(url.href)
    optsSeen.push(options)
    const location=url.hostname==="example.org"?"https://www.example.org/en/":
      url.hostname==="cross.example.org"?"https://unrelated.org/":null
    const res=Object.assign(Readable.from([Buffer.from(loader)]),{
      statusCode:location?302:200,headers:{"content-type":"text/html",location}
    })
    return Object.assign(new EventEmitter(),{end:()=>respond(res)})
  })
  syncBuiltinESMExports()
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()})
  for(const invalid of ["", "http://127.0.0.1", "ftp://example.org", "https://member@example.org", "localhost", "example.org:8080"])
    assert.deepEqual(await detectGATags(invalid),[])
  assert.deepEqual(addresses,[])
  assert.deepEqual(await detectGATags("mixed.example.org"),[])
  assert.deepEqual(await detectGATags("broken.example.org"),[])
  await assert.rejects(readHomepage("slow.example.org",10),/timeout/)
  assert.deepEqual(requests,[])
  const results=await Promise.all([detectGATags("http://example.org/private?key=secret#fragment"),detectGATags("example.org")])
  assert.deepEqual(results,[[id],[id]])
  results[0].length=0
  assert.deepEqual(await detectGATags("example.org"),[id])
  assert.deepEqual(requests,["https://example.org/","https://www.example.org/en/"])
  for(const opts of optsSeen){
    assert.equal(opts.agent,false)
    assert.equal(opts.family,4)
    assert.deepEqual(Object.keys(opts.headers??{}).sort(),["Accept","Accept-Encoding","User-Agent"])
    assert.ok(opts.lookup)
    opts.lookup("example.org",{},(err,address)=>{assert.equal(err,null);assert.equal(address,ip)})
  }
  assert.deepEqual(await detectGATags("cross.example.org"),[])
  assert.deepEqual(requests.slice(2),["https://cross.example.org/"])
})
