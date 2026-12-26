import { Pool } from "pg"
import { betaMember } from "../src/lib/auth/beta"
import { createEmailSender } from "../src/lib/auth/email"
import { metaPilots } from "../src/infrastructure/meta/pilot"
import { instagramConfig, shareInstagram } from "../src/infrastructure/meta/channel-config"
import { instagramProvider } from "../src/infrastructure/meta/instagram"
import { pilotMatches } from "../src/infrastructure/postgres/autopilot-store"
import { currentMourningDeclarations } from "../src/blueprints/social/calendar/declarations.server"
import { instagramTick } from "../src/worker/instagram-autopilot"

async function main(){
  const args=process.argv.slice(2)
  const pilots=metaPilots(),pilot=pilots[0]
  if(args.length>1||(args.length===1&&args[0]!=="--check")||!process.env.DATABASE_URL||
    process.env.UNDA_ACCESS_MODE!=="closed-beta"||pilots.length!==1||!pilot||!pilotMatches(pilot)||
    !betaMember(pilot.ownerId)||instagramConfig(pilot)!=="2994863217553205"||!shareInstagram())throw Error()
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:4,statement_timeout:15000})
  try{
    if(args[0]==="--check"){
      currentMourningDeclarations()
      await pool.query("SELECT a.mode,t.state FROM ig_autopilot a JOIN ig_autopilot_items t USING(owner_id,brand_id) LIMIT 0")
      console.log("AUTOPILOT_CHECK_OK")
      return
    }
    await instagramTick({pool,pilot,instagram:instagramProvider(pilot.graph.version,fetch,pilot.graph.appSecret),
      sendEmail:async msg=>{
        if(!process.env.RESEND_API_KEY||process.env.AUTH_EMAIL_MODE==="preview")throw Error()
        await createEmailSender()(msg)
      }})
  }finally{await pool.end()}
}
main().catch(()=>{ console.error("AUTOPILOT_UNAVAILABLE");process.exitCode=1 })
