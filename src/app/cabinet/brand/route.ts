import { authenticateAccountRequest } from "../../_server/auth"
import { back } from "../../_server/sandbox"
import { getDatabasePool } from "../../_server/database"
import { rememberBrand } from "../../_server/active-brand"
import { editWorkspace } from "../../../lib/billing/workspace"

export async function POST(request:Request){
  const auth=await authenticateAccountRequest(request)
  if(auth.error)return auth.error
  const data=await request.formData()
  const action=String(data.get("action"))
  const tab=["week","strategy","content"].includes(action)?action:
    data.get("next")==="connections"?"connections":"brand"
  const id=await editWorkspace(getDatabasePool(),auth.session.user.id,data)
  if(id&&action!=="archive")await rememberBrand(id)
  return back("/cabinet?tab="+tab+(id?action==="select"?"":"&saved=1":"&issue=brand"))
}
