import { createHash } from "node:crypto"
import type { Pool } from "pg"
import { callbackPath, type Pilot } from "./pilot"

// A configuration is a permission template. It never selects an account.
// The IG media fetch path is separate and disabled unless explicitly enabled.
// The login template ID is public. Only this closed-beta UNDA Page uses it
// by default. Other Pages require a separate, deliberate deployment decision.
export function instagramConfig(pilot:Pilot,env:NodeJS.ProcessEnv=process.env){
  const unda=pilot.graph.appId==="1717116366864383"&&pilot.graph.businessId==="4568349533377368"&&
    pilot.pageId==="1549294398259662"&&(!pilot.instagram||pilot.instagram.username.toLowerCase()==="unda_pro")
  return env.META_INSTAGRAM_CONFIG_ID??(unda?"2994863217553205":"")
}
export const shareInstagram=(env:NodeJS.ProcessEnv=process.env)=>env.META_INSTAGRAM_TRANSFER==="true"&&/^[1-9]\d{0,31}$/.test(env.META_INSTAGRAM_CONFIG_ID??"")
const hash=(text:string)=>createHash("sha256").update(text).digest()

export async function requestPilot(url:URL,pilots:Pilot[],pool:Pool,sessionId:string){
  const q=url.searchParams
  if(!pilots[0]||q.getAll("brand").length>1||q.getAll("panel").length>1)return null
  let brandId=q.get("brand")
  if(url.pathname===callbackPath){
    const state=q.get("state")??""
    if(brandId!==null||q.has("panel")||q.getAll("state").length!==1||!/^(ig|fb)_[\w-]{40}$/.test(state))return null
    // Callback URLs are fixed in Meta. Look up the brand by the original
    // session-bound state and then consume it atomically inside its own flow.
    const ig=state.startsWith("ig_")
    const match=await pool.query<{brand_id:string}>(ig?
      `SELECT brand_id FROM ig_trial_attempts WHERE state_hash=$1 AND session_id=$2 AND owner_id=$3
        AND created_at>clock_timestamp()-interval '10 minutes'`:
      `SELECT s.brand_id FROM facebook_authorizations a JOIN facebook_spaces s ON s.space=a.space
        WHERE a.state_hash=$1 AND a.session_hash=$2 AND s.owner_id=$3 AND a.phase='pending'
        AND a.expires_at>clock_timestamp() AND s.expires_at IS NULL`,
      [hash(state),ig?sessionId:hash(sessionId),pilots[0].ownerId])
    if(match.rowCount!==1||!match.rows[0])return null
    brandId=match.rows[0].brand_id
  }
  if(brandId===null)return pilots[0]
  return pilots.find(p=>p.brandId===brandId)??null
}
