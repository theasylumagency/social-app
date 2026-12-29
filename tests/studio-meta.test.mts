import {randomBytes} from "node:crypto"
import test from "node:test"
import assert from "node:assert/strict"
import {studioMeta,studioLogin} from "../src/infrastructure/meta/studio-meta"
import {metaOrigin,callbackPath,type Pilot} from "../src/infrastructure/meta/pilot"
import {channelFlow} from "../src/infrastructure/web/channel-flow"
import type {ChannelStore} from "../src/infrastructure/postgres/channel-store"

test("Studio only hands an exact login URL for our own signed flow to the client",()=>{
  const state="ig_"+randomBytes(30).toString("base64url")
  const url="https://www.facebook.com/v27.0/dialog/oauth?"+new URLSearchParams({state,client_id:"23",config_id:"100",
    redirect_uri:metaOrigin+callbackPath,response_type:"code"})
  assert.equal(studioLogin(url,state).status,200)
  for(const wrong of [url+"&extra=1",url.replace("facebook.com","facebook.com.example.org"),
    url.replace("callback","other"),url.replace("ig_","fb_")])assert.throws(()=>studioLogin(wrong,state))
})

test("Instagram from Studio validates the requested linked identity and only returns to the research view",async t=>{
  const old=process.env.META_INSTAGRAM_CONFIG_ID
  t.after(()=>{if(old===undefined)delete process.env.META_INSTAGRAM_CONFIG_ID;else process.env.META_INSTAGRAM_CONFIG_ID=old})
  process.env.META_INSTAGRAM_CONFIG_ID="902"
  const page={id:"123",name:"Workshop",businessId:"82",businessName:"Company"}
  const scope={ownerId:"member",brandId:"study:a",sessionId:"session",review:false}
  const pilot:Pilot={ownerId:scope.ownerId,brandId:scope.brandId,key:randomBytes(32).toString("base64"),
    pageId:page.id,connectedPage:page,selectable:true,graph:{appId:"171",configId:"192",
      appSecret:"fake-app-key",version:"v27.0",businessId:page.businessId,redirectUri:metaOrigin+callbackPath}}
  const md=studioMeta(pilot,scope.sessionId)
  const {url,csrf,needsName}=md.instagram!
  assert.equal(needsName,true)
  assert.equal(md.page,page.name)
  assert.equal(md.username,"")
  assert.ok(!JSON.stringify(md).includes(pilot.key))
  const dbState={pending:"",bound:[] as string[]}
  const store={connection:async()=>({page,token:"test-fb"})}
  const db={
    async connection(){return null},
    async start(){return dbState.pending="ig_"+randomBytes(30).toString("base64url")},
    async consume(state:string){
      if(!state||state!==dbState.pending)return false
      dbState.pending=""
      return true
    },
    async bind(_token:string,a:{username:string}){dbState.bound.push(a.username)}
  } as unknown as ChannelStore
  const permissions=["business_management","instagram_manage_insights","instagram_basic","pages_show_list","pages_read_engagement","instagram_content_publish"]
  const account={id:"455",username:"selected.ig"}
  const calls:string[]=[]
  const transport:typeof fetch=async(input,init)=>{
    const req=new Request(input,init),path=new URL(req.url).pathname.replace(/^\/v27\.0\//,"")
    calls.push(req.method+" "+path)
    if(path==="oauth/access_token")return Response.json({access_token:"private-user",expires_in:90001})
    if(path==="me/permissions")return Response.json({data:permissions.map(permission=>({permission,status:"granted"}))})
    if(path==="123"||path==="me")return Response.json({id:"123",access_token:"private-page",instagram_business_account:account})
    throw Error("unexpected provider call")
  }
  const run=(req:Request)=>channelFlow(req,{scope,pilot,db,store,configId:"902",sharing:false,transport,
    asset:async()=>null,visuals:async()=>[],reels:async()=>[]})
  const start=(username:string,proof=csrf,action="studio")=>run(new Request(metaOrigin+url,{method:"POST",headers:{origin:metaOrigin},
    body:new URLSearchParams({action,csrf:proof,username})}))
  assert.equal((await start("bad..name")).status,422)
  assert.equal((await start("")).status,422)
  assert.equal((await start("sample",md.facebook.csrf)).status,403)
  assert.equal((await start("sample",csrf,"disconnect")).status,403)
  assert.equal(dbState.pending,"")
  for(const outcome of ["cancelled","mismatch","connected"]){
    const login=await start(outcome==="mismatch"?"@wrong.ig":"@selected.ig")
    assert.equal(login.status,200)
    const target=new URL((await login.json()).url)
    assert.equal(target.origin,"https://www.facebook.com")
    const cookie=login.headers.getSetCookie().map(s=>s.split(";")[0]).join("; ")
    const query="?state="+target.searchParams.get("state")+(outcome==="cancelled"?"&error=access_denied":"&code=mock")
    const callback=()=>run(new Request(metaOrigin+callbackPath+query,{headers:{cookie}}))
    const result=await callback()
    assert.equal(result.headers.get("location"),metaOrigin+"/cabinet?tab=brand&connection="+outcome)
    await callback()
    assert.deepEqual(dbState.bound,outcome==="connected"?["selected.ig"]:[])
  }
  assert.deepEqual(calls.filter(c=>c.startsWith("POST")&&!c.endsWith("oauth/access_token")),[])
})
