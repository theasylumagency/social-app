// Run only from the pinned production release with facebook-check.py.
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
  const {rows}=await pool.query("SELECT s.space,s.page,s.iv,s.tag,s.ciphertext,p.post_id FROM facebook_spaces s JOIN facebook_posts p ON p.space=s.space AND p.page=s.page WHERE s.owner_id=$1 AND s.brand_id=$2 AND s.page->>'id'=$3 AND p.status='published' AND s.expires_at IS NULL ORDER BY p.published_at DESC LIMIT 1",[pilot.ownerId,pilot.brandId,pilot.pageId])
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
  const safeGet=async(url,init)=>{
    if(init.method!=="GET"||!String(url).startsWith(root))throw Error()
    const res=await fetch(url,init)
    const what=url.searchParams.get("fields")?.split(",")[1]?.split(".")[0]
    if(["comments","reactions","shares"].includes(what)){
      const raw=await res.clone().json()
      const field=raw[what]
      const message=String(raw.error?.message??"").toLowerCase()
      if(raw.error){
        const allowed=["pages_read_engagement","pages_read_user_content","pages_manage_engagement","pages_manage_posts","business_management","read_insights","page public content access","advanced access","development mode","app review","permission","feature"]
        const tags=allowed.filter(word=>message.includes(word))
        console.log("FB_"+what.toUpperCase(),tags.slice(0,2).join(" ").toUpperCase()||"OTHER")
      }
      const count=what==="shares"?field?.count:field?.summary?.total_count
      console.log("FB_"+what.toUpperCase(),res.status,n(raw.error?.code),n(raw.error?.error_subcode),field?"PRESENT":"ABSENT",n(count))
    }
    return res
  }
  const graph=createFacebook({...pilot.graph,configId:"1493160016340974"},safeGet)
  const r=await graph.results(token,p,id)
  console.log("FB_RESULTS",...[r.views,r.reach,r.reactions,r.comments,r.shares].map(n))
  stage=4
  async function probe(label,path,params){
    const url=new URL(root+id+path)
    url.search=new URLSearchParams({...params,appsecret_proof:proof}).toString()
    const res=await fetch(url,{method:"GET",redirect:"error",signal:AbortSignal.timeout(7000),headers:{Authorization:"Bearer "+token}})
    const v=await res.json()
    let count=v.summary?.total_count??v.reactions?.summary?.total_count
    const types=v.data?.[0]?.values?.[0]?.value
    if (label==="TYPES" && types)console.log("FB_TYPES",Array.isArray(types)?"ARRAY":"OBJECT",Object.keys(types).length)
    if(types && typeof types==="object"&&!Array.isArray(types)&&Object.values(types).every(x=>n(x)!=="-"))
      count=Object.values(types).length?Object.values(types).reduce((a,b)=>a+b,0):"EMPTY"
    console.log("FB_"+label,res.status,n(v.error?.code),n(v.error?.error_subcode),count==="EMPTY"?"EMPTY":n(count))
  }
  if(r.reactions==null){
    await probe("EDGE_R","/reactions",{limit:"0",summary:"total_count"})
    await probe("TYPES","/insights",{metric:"post_reactions_by_type_total",period:"lifetime"})
  }
  if(r.comments==null)await probe("EDGE_C","/comments",{limit:"0",summary:"true",filter:"stream"})
  console.log("FB_CHECK OK")
}
try{await check()}catch(e){console.log("FB_CHECK STAGE",stage,/^[0-9A-Z]{5,12}$/.test(e.code??"")?e.code:"NA");process.exitCode=1}finally{await pool.end()}
