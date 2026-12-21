// Host-local installation only. The private key and server environment file
// never leave the root-only directory. No secrets on argv, stdout or stderr.
import fs from "node:fs"
import crypto from "node:crypto"
import path from "node:path"
const command=process.argv[2]
const base="/etc/unda-social", target=base+"/openai.env"
const priv=base+"/.install.pem"
const safe=(value)=>{if(!value)throw new Error("guard")}
const stat=(p)=>fs.lstatSync(p,{throwIfNoEntry:false})
const digest=(buf)=>crypto.createHash("sha256").update(buf).digest("hex")
process.umask(0o077)
async function relay(){
  // Unprivileged, no key material in this process. Only the public JWK and
  // a single encrypted, fixed-size delivery. No binary, headers or input logs.
  safe(process.getuid()!==0)
  const http=await import("node:http")
  const jwk=fs.readFileSync("public.json")
  const url=fs.readFileSync("route","utf8")
  const out=fs.openSync("sealed","wx",0o600)
  let used=false
  const server=http.createServer({maxHeaderSize:8192,requestTimeout:12000},(req,res)=>{
    const done=(status,body="")=>{res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store",Connection:"close"});res.end(body)}
    if(used||req.url!==url)return done(404)
    if(req.method==="GET")return done(200,jwk)
    if(req.method!=="POST"||Number(req.headers["content-length"])>800)return done(400)
    let text=""
    req.setEncoding("utf8")
    req.on("data",c=>{text+=c;if(text.length>800)req.destroy()})
    req.on("end",()=>{
      if(used)return done(409)
      if(text==="probe")return done(200,'{"ready":true}')
      if(!/^[a-zA-Z0-9_-]{683}$/.test(text)||Buffer.from(text,"base64url").length!==512)return done(400)
      used=true
      fs.writeFileSync(out,text)
      fs.closeSync(out)
      done(201,JSON.stringify({receipt:digest(text)}))
      server.close()
    })
  })
  server.on("error",()=>process.exit(1))
  server.listen("incoming.sock",()=>fs.chmodSync("incoming.sock",0o600))
  setTimeout(()=>process.exit(1),540000).unref()
}
async function main(){
  if(command==="relay")return relay()
  safe(process.getuid()===0 && fs.realpathSync(base)===base && stat(base).uid===0 && (stat(base).mode&0o077)===0)
  if(command==="prepare"){
    safe(!stat(target)&&!stat(priv))
    const {publicKey,privateKey}=crypto.generateKeyPairSync("rsa",{modulusLength:4096})
    fs.writeFileSync(priv,privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600,flag:"wx"})
    const {kty,n,e}=publicKey.export({format:"jwk"})
    const data=JSON.stringify({kty,n,e})
    fs.writeFileSync("public.json",data,{mode:0o644,flag:"wx"})
    fs.writeFileSync("route","/setup-"+crypto.randomBytes(16).toString("hex"),{mode:0o644,flag:"wx"})
    console.log("PUBLIC_SHA256 "+digest(data))
  }else if(command==="decrypt"){
    safe(process.argv[3]==="--workspace"&&process.argv[4]===base&&process.argv[5]==="--target"&&process.argv[6]===target)
    safe(!stat(target)&&stat(priv).isFile()&&stat(priv).uid===0&&stat(priv).nlink===1)
    const sealed=fs.readFileSync(0,"utf8")
    const receipt=process.argv[7]
    safe(/^[0-9a-f]{24}$/.test(receipt)&&digest(sealed).startsWith(receipt))
    const raw=crypto.privateDecrypt({key:fs.readFileSync(priv),oaepHash:"sha256",padding:crypto.constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(sealed,"base64url"))
    const value=raw.toString("utf8").trim()
    safe(/^sk-[A-Za-z0-9_-]{16,400}$/.test(value))
    fs.writeFileSync(target,"OPENAI_API_KEY="+value+"\n",{mode:0o600,flag:"wx",flush:true})
    raw.fill(0)
    fs.unlinkSync(priv)
    console.log("UNDA_KEY_SAVED")
  }else if(command==="verify"){
    safe(stat(target).uid===0 && (stat(target).mode&0o077)===0 && stat(target).isFile() && path.dirname(fs.realpathSync(target))===base)
    const value=fs.readFileSync(target,"utf8").trim().match(/^OPENAI_API_KEY=(sk-[A-Za-z0-9_-]{16,400})$/)?.[1]
    safe(value)
    const res=await fetch("https://api.openai.com/v1/models",{redirect:"error",headers:{authorization:"Bearer "+value},signal:AbortSignal.timeout(25000)})
    console.log("UNDA_PROVIDER_HTTP "+res.status)
    safe(res.ok)
    const ids=new Set((await res.json()).data.map(m=>m.id))
    for(const m of ["gpt-6.3-astra","gpt-5.6-terra","gpt-5.6-sol","gpt-5.4-nano"])console.log(m+" "+ids.has(m))
    safe(ids.has("gpt-6.3-astra"))
  }else throw Error()
}
main().catch(()=>{console.error("UNDA_SETUP_GUARD");process.exitCode=1})
