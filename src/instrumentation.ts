// Only the Node app has the existing Meta pilot configuration. Do not copy
// credentials to the renderer or start a new external publishing service.
export async function register(){
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const {startOriginalClock} = await import("./app/_server/original-clock")
    startOriginalClock()
  }
}
