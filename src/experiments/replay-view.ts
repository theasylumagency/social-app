import type {Pool} from "pg"
import {studioProfile} from "../infrastructure/postgres/studio-access"

export const REPLAY_DIR="/var/lib/unda-weekly-experiment"
const headers={
  "Cache-Control":"private, no-store, max-age=0",
  "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
  "X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","X-Robots-Tag":"noindex, nofollow",
  "Referrer-Policy":"no-referrer","Content-Type":"text/html; charset=utf-8",
}

// Only the rendered copy of this local experiment is web-readable. No route
// parameters, arbitrary file reads, model calls or write operations.
export async function replayResponse(owner:string|undefined,db:()=>Pool,read:()=>Promise<string>) {
  const absent=()=>new Response(null,{status:404,headers})
  if(!owner)return absent()
  try {
    const item=JSON.parse(await read())
    if(item?.ownerId!==owner || typeof item.brandId!=="string" || typeof item.runId!=="string" ||
        typeof item.html!=="string" || !item.html.trim() || !Number.isFinite(item.until) || item.until<Date.now())return absent()
    const pool=db()
    if(!await studioProfile(pool,owner,item.brandId))return absent()
    const found=await pool.query("SELECT 1 FROM weekly_planning_runs WHERE owner_user_id=$1 AND brand_id=$2 AND id=$3 AND week_start=$4::date",
      [owner,item.brandId,item.runId,item.week])
    if(found.rowCount!==1)return absent()
    return new Response(item.html,{headers})
  } catch { return absent() }
}
