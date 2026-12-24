import type {Pool,PoolClient} from "pg"

// Inspect the current entitlement without initiating any billing operations.
export async function subscribed(db: Pool|PoolClient, owner:string) {
  const {rowCount}=await db.query(`SELECT 1 FROM workspaces w JOIN billing_access c ON w.id=c.workspace_id
    WHERE w.owner_user_id=$1 AND c.state='approved' AND c.demo_refund_at IS NULL
    AND c.demo_expired_at IS NULL AND c.cycle_end>now() LIMIT 1`,[owner])
  return rowCount===1
}

const tabs = [
  ["overview","მიმოხილვა"],["brand","ბრენდი"],["strategy","სტრატეგია"],
  ["week","კვირის გეგმა"],["content","პოსტები"],["results","შედეგები"],["connections","კავშირები"],
  ["subscription","გამოწერა"],["account","პარამეტრები"]
] as const
// The host's shared frame still understands the legacy research key.
type Tab = typeof tabs[number] | readonly ["research",string]
export function navigation(paid:boolean,hasStudy=true):Tab[]{
  return tabs.filter(([key])=>paid||["overview","subscription","account"].includes(key)||
    (hasStudy&&["brand","strategy","week"].includes(key)))
}
