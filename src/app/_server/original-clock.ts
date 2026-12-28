import "server-only"
import {getDatabasePool} from "./database"
import {runOriginalSchedule} from "../../infrastructure/web/original-schedule"

export function startOriginalClock(){
  if(process.env.NODE_ENV!=="production"||
     process.env.UNDA_ACCESS_MODE!=="closed-beta"||process.env.META_TRIAL_ENABLED!=="true"||
     process.env.NEXT_PHASE==="phase-production-build")return
  async function poll(){
    try{await runOriginalSchedule(getDatabasePool())}
    catch{console.warn("Scheduled original check deferred")}
    finally{setTimeout(poll,5000).unref()}
  }
  setTimeout(poll,5000).unref()
}
