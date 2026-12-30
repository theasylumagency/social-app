import {readFile} from "node:fs/promises"
import {currentSession} from "../../_server/auth"
import {getDatabasePool} from "../../_server/database"
import {REPLAY_DIR,replayResponse} from "../../../experiments/replay-view"

export const dynamic="force-dynamic"
export const runtime="nodejs"
export async function GET() {
  const session=await currentSession()
  return replayResponse(session?.user.emailVerified?session.user.id:undefined,getDatabasePool,
    ()=>readFile(REPLAY_DIR+"/report.json","utf8"))
}
