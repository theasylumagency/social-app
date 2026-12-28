// Only the Node app has the existing Meta pilot configuration. Do not copy
// credentials to the renderer or start a new external publishing service.
export async function register(){
  if(process.env.NEXT_RUNTIME!=="nodejs"||process.env.NODE_ENV!=="production"||
     process.env.UNDA_ACCESS_MODE!=="closed-beta"||process.env.META_TRIAL_ENABLED!=="true"||
     process.env.NEXT_PHASE==="phase-production-build")return
  const {getDatabasePool}=await import("./app/_server/database")
  const {runOriginalSchedule}=await import("./infrastructure/web/original-schedule")
  async function poll(){
    try{await runOriginalSchedule(getDatabasePool())}
    catch{console.warn("Scheduled original check deferred")}
    finally{setTimeout(poll,5000).unref()}
  }
  setTimeout(poll,5000).unref()
}
