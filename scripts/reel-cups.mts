// One reserved request, no API credentials here. Each charge requires its own mode.
// Run only as unda through rr after verifying the active release.
import { Pool } from "pg"
import { reelAction, reelAccess, reelTransaction } from "../src/infrastructure/postgres/reel-store"
import { usageCost } from "../src/application/admin-console/prices"
import { validateReelDirection } from "../src/blueprints/social/reels"

const request = "038b951e-73ab-438d-8ada-e0ce00b54f61"
const approved = "52ca64c7-4b50-42bd-bfe5-b7bf9524c36f"
const concept = "ორი ხელნაკეთი ჭიქა. მარცხენაზე ლურჯი ზოლი თითქმის ძირამდე ჩამოდის, მარჯვენაზე კიდესთან ჩერდება. ხანდაზმულ წყვილს დღემდე თავისი ჭიქა აქვს. ერთის დანაოჭებული ხელი ჯერ კიდევ ჰაერშია, მეორე უკვე ზუსტად მის ჭიქას უსრიალებს. ეს პატარა, წინასწარ ნაგრძნობი მოძრაობა გვიჩვენებს, რამდენი წელია ერთმანეთს იცნობენ. ქალი ერთ ძალიან მოკლე ქართულ რეპლიკას ამბობს, თითქოს მხოლოდ მას ესმის. ჩვენ სიტყვებით ნუ აგვიხსნი, რა მოხდა."
const goal = "მაყურებელმა სქროლვა შეწყვიტოს და თავისი ახლობელი გაახსენდეს. არც გაყიდვა, არც სლოგანი."
const profile = {signature:"წინა ვიდეოში დამკვეთს განსაკუთრებით მოეწონა სითბო და გულწრფელობა. შევინარჩუნოთ მოულოდნელი ადამიანური ჟესტი და პაუზა. ხელების ბუნებრიობას დავაკვირდეთ.",voice:"",flowVoice:"Sulafat"}
const action = process.argv[2]
const pool = new Pool({connectionString:process.env.DATABASE_URL})
function requireStage(ok:unknown): asserts ok { if(!ok) throw Error("hold") }
const safe = (s:unknown) => String(s??"").replace(/[\p{C}]/gu," ").slice(0,1200)
async function main() {
  requireStage(["cups","movie","result","inspect","source"].includes(action??"") && process.env.DATABASE_URL)
  process.env.BILLING_MODE="flitt-sandbox"
  const {rows:[ref]} = await pool.query(`SELECT s.owner_id,s.brand_id,p.photo FROM facebook_posts p
    JOIN facebook_spaces s ON s.space=p.space JOIN brands b ON b.id=s.brand_id
    JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=s.owner_id
    WHERE p.id=$1 AND p.page->>'id'='1549294398259662' AND s.expires_at IS NULL
      AND p.status='published' AND p.published_at IS NOT NULL AND p.post_id IS NOT NULL
      AND NOT p.photo_story AND p.cards IS NULL AND p.message LIKE '%ორი ერთნაირი ჭიქა%' AND p.message LIKE '%ლურჯი ზოლი%'
      AND p.mime='image/jpeg' AND octet_length(p.photo) BETWEEN 1 AND 4000000
      AND p.content_hash=sha256(convert_to('[' || to_json(p.message)::text || ',"image/jpeg"]','UTF8') || p.photo)`,[approved])
  requireStage(ref?.photo)
  const {owner_id:owner,brand_id:brand} = ref
  await reelAccess(pool,owner,brand)
  if(action==="source"){console.log("CUPS_PHOTO_OK",ref.photo.length);return}
  if(action!=="result") requireStage((await pool.query("SELECT 1 FROM reel_worker WHERE owner_id=$1 AND last_seen>now()-interval '90 seconds'",[owner])).rowCount)
  if(action==="cups"){
    await reelTransaction(pool,async db=>{
      await db.query("SELECT id FROM brands WHERE id=$1 FOR UPDATE",[brand])
      requireStage(!(await db.query("SELECT 1 FROM reel_jobs WHERE owner_id=$1 AND brand_id=$2",[owner,brand])).rowCount)
      await db.query(`INSERT INTO reel_jobs(id,owner_id,brand_id,request_id,concept,goal,profile,reference_jpeg)
        VALUES($1,$2,$3,$1,$4,$5,$6,$7)`,[request,owner,brand,concept,goal,profile,ref.photo])
    })
    console.log("CUPS_QUEUED_ONCE")
    return
  }
  const {rows:[job]} = await pool.query(`SELECT id,state,inspection,direction,seconds,audio,inspection_note,
    (SELECT octet_length(content) FROM reel_movies WHERE job_id=j.id) AS bytes
    FROM reel_jobs j WHERE id=$1 AND request_id=$1 AND owner_id=$2 AND brand_id=$3 AND reference_jpeg=$4`,[request,owner,brand,ref.photo])
  requireStage(job)
  console.log("CUPS",job.state,job.inspection??"-",job.seconds??"-",job.audio??"-",job.bytes??"-")
  const {rows} = await pool.query(`SELECT model,occurred_at::date::text AS day,input_tokens::int AS input,
    output_tokens::int AS output,cached_tokens::int AS cached,cache_write_tokens::int AS written,
    invoice_usd::float8 AS invoice,metered,outcome,step,reel_meter FROM model_usage WHERE owner_id=$1 AND brand_id=$2
    AND id=ANY($3) ORDER BY occurred_at`,[owner,brand,["reel-script-","reel-video-","reel-review-"].map(p=>p+request)])
  let total = 0
  for (const r of rows) {
    const cost=r.metered?usageCost({...r,invoiceUsd:r.invoice,cacheWrite:r.written,seconds:0,long:false}):null
    console.log(r.step,r.outcome,r.model,r.input,r.output,cost?.toFixed(8)??"unknown")
    if(cost===null) console.log("METER",JSON.stringify(r.reel_meter))
    total+=cost??Infinity
  }
  if(action==="result"){
    if(job.direction)console.log("SPEECH",safe(job.direction.speech))
    if(job.inspection_note)console.log("NOTE",safe(job.inspection_note))
    return
  }
  requireStage(total>0 && rows.every(r=>r.metered&&r.outcome==="ok") && !validateReelDirection(job.direction).length)
  if(action==="movie"){
    requireStage(job.state==="script" && rows.length===1 && total<=0.45 && /[ა-ჰ]/u.test(job.direction.speech))
  }else requireStage(job.state==="ready" && !job.inspection && rows.length===2 && total<=1.8)
  await reelAction(pool,owner,{action:action==="movie"?"render":"inspect",brand,id:job.id,approve:true})
  console.log("CUPS_APPROVED_ONCE",action)
}
try { await main() } catch(err) {
  const code=(err as {code?:string}).code
  console.log("CUPS_HOLD",code&&/^[A-Z0-9]{5}$/.test(code)?code:"precondition")
  process.exitCode=1
} finally { await pool.end() }
