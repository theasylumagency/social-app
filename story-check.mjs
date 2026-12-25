// Run only from the pinned production release with story-check.py.
// Neither tokens, provider error messages nor raw responses may leave the process.
import pg from "pg"
import {createHmac} from "node:crypto"
import {createConnectionContextCipher} from "./src/infrastructure/zernio/connection-context.ts"
import {metaPilot} from "./src/infrastructure/meta/pilot.ts"
import {createFacebook} from "./src/infrastructure/meta/facebook.ts"

const pool=new pg.Pool({host:"/var/run/postgresql",database:"unda",user:"unda",connectionTimeoutMillis:6000,options:"-c default_transaction_read_only=on"})
let stage=1
const n=x=>Number.isSafeInteger(x)&&x>=0?String(x):"-"
async function check(){
  const pilot=metaPilot()
  if (!pilot)throw Error()
  stage=11
  const {rows}=await pool.query("SELECT s.space,s.page,s.iv,s.tag,s.ciphertext,p.post_id FROM facebook_spaces s JOIN facebook_posts p ON p.space=s.space AND p.page=s.page WHERE s.owner_id=$1 AND s.brand_id=$2 AND s.page->>'id'=$3 AND p.status='published' AND p.photo_story AND p.published_at>clock_timestamp()-interval '24 hours' AND s.expires_at IS NULL ORDER BY p.published_at DESC LIMIT 1",[pilot.ownerId,pilot.brandId,pilot.pageId])
  stage=2
  const row=rows[0]
  const p=row.page
  const id=row.post_id
  if(p.businessId!==pilot.graph.businessId||p.id!==pilot.pageId||!(/^\d+_\d+$/.test(id))||!id.startsWith(p.id+"_"))throw Error()
  const aad=JSON.stringify(["facebook.page.v1",row.space.toString("hex"),p.businessId,p.businessName,p.id,p.name])
  const token=createConnectionContextCipher(pilot.key).open(row,aad)
  const root="https://graph.facebook.com/"+pilot.graph.version+"/"
  const proof=createHmac("sha256",pilot.graph.appSecret).update(token).digest("hex")
  stage=3
  const short=id.slice(p.id.length+1)
  const names={post_media_view:"VIEW",post_total_media_view_unique:"REACH"}
  let active=false
  const safeGet=async(url,init)=>{
    if(init.method!=="GET"||!String(url).startsWith(root)||init.redirect!=="error")throw Error()
    const edge=url.pathname.split("/").slice(2).join("/")
    const metric=url.searchParams.get("metric")
    const kind=names[metric]
    if(kind ? (!active||![id+"/insights",short+"/insights"].includes(edge))
        : ![p.id,p.id+"/stories","me"].includes(edge))throw Error()
    const res=await fetch(url,init)
    if(edge===p.id+"/stories"){
      const payload=JSON.parse(await res.clone().text(),(k,x,c)=>k==="post_id"&&typeof x==="number"?c?.source:x)
      const matches=payload.data?.filter(r=>[id,short].includes(r.post_id)&&r.status?.toLowerCase()==="published")??[]
      active=matches.length===1
      console.log("FB_RECEIPT",n(matches.length),matches[0]?.post_id===short?"SHORT":"COMPOSITE")
    }
    if(kind){
      const v=await res.clone().json()
      const item=v?.data?.find(x=>x.name===metric)
      const suffix="/insights/"+metric+"/lifetime"
      const binding=!item?.id?"NONE":item.id===id+suffix?"FULL":item.id===short+suffix?"SHORT":"OTHER"
      console.log("FB_"+kind,edge.startsWith(id+"/")?"FULL":"SHORT",n(res.status),n(v?.error?.code),
        n(v?.error?.error_subcode),n(v?.data?.length),binding,n(item?.values?.[0]?.value))
    }
    return res
  }
  const graph=createFacebook({...pilot.graph,configId:"1493160016340974"},safeGet)
  const r=await graph.results(token,p,id,true,true)
  console.log("FB_RESULTS",n(r.views),n(r.reach))
  if(!active||!r.permalink)throw Error()
  stage=4
  for(const [metric,count] of [["post_media_view",r.views],["post_total_media_view_unique",r.reach]]){
    if(count!==null)continue
    const url=new URL(root+short+"/insights")
    url.search=new URLSearchParams({metric,period:"lifetime",appsecret_proof:proof}).toString()
    await safeGet(url,{method:"GET",redirect:"error",signal:AbortSignal.timeout(7000),headers:{Authorization:"Bearer "+token}})
  }
  console.log("FB_CHECK OK")
}
try{await check()}catch{console.log("FB_CHECK STAGE",stage);process.exitCode=1}finally{await pool.end()}
