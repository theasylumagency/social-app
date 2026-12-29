import { createHash, randomBytes, randomUUID } from "node:crypto"
import { hashPassword } from "better-auth/crypto"
import { createLocalAccountIssuer } from "@better-auth/core/db"
import type { Pool, PoolClient } from "pg"
import { betaMember } from "./beta"
import { internalAdminEmails } from "./internal-admin"
import type { SendAuthEmail } from "./email"
import { renderEmail } from "./email-layout"
import { welcomeEmail } from "./email-messages"
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "./policy"
import { registered } from "../measurement-receipts"

const sha = (value: string) => createHash("sha256").update(value).digest("hex")
const hex = /^[a-f0-9]{64}$/
const now = () => Math.floor(Date.now() / 1000)
type Invite = { id: string; addressHash: string; until: number }
export const emailProofName = "__Host-unda_email_enrollment"

function settings(): Invite | null {
  const raw = process.env.UNDA_BETA_EMAIL_INVITE
  if (!raw || process.env.UNDA_ACCESS_MODE !== "closed-beta" || process.env.UNDA_BETA_GOOGLE_INVITE) return null
  const pieces = /^v1:([1-9]\d{9}):([1-9]\d{9}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(raw)
  if (!pieces || raw !== pieces[0]) return null
  const start = Number(pieces[1]), until = Number(pieces[2]), addressHash = pieces[3]!
  if (now() < start || now() >= until || until - start > 1800) return null
  const id = "beta_email_" + sha("unda:beta:email:v1:" + pieces[4] + ":" + addressHash)
  if (!betaMember(id) || id === process.env.META_TRIAL_OWNER_ID) return null
  for (const list of [process.env.UNDA_ADMIN_EMAILS, process.env.UNDA_VISUAL_PILOT_EMAILS]) {
    for (const email of internalAdminEmails(list ?? "")) if (sha(email) === addressHash) return null
  }
  return { id, until, addressHash }
}

type Db = Pool | PoolClient
async function vacant(db: Db, grant: Invite) {
  const result = await db.query(`SELECT 1 FROM auth_user WHERE id=$1 OR
    encode(sha256(convert_to(lower(btrim(email)),'UTF8')),'hex')=$2 LIMIT 1`,[grant.id,grant.addressHash])
  return result.rowCount === 0 && settings()?.id === grant.id
}

const key = (g: Invite) => "beta-email:" + g.id
function normalize(value: unknown) {
  if (typeof value !== "string" || value.length > 254) return ""
  const email = value.trim().toLowerCase()
  return /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) ? email : ""
}
async function provenEmail(db: Db, grant: Invite, token: string) {
  if (!hex.test(token) || token.length !== 64) return null
  const row = await db.query<{ value:string }>(`SELECT value FROM auth_verification
    WHERE id=$1 AND identifier=$2 AND "expiresAt">clock_timestamp()`, ["mail_" + sha(token), key(grant)])
  const email = normalize(row.rows[0]?.value)
  return email && sha(email) === grant.addressHash ? email : null
}

export async function emailEnrollment(pool: Pool, proof = "") {
  const grant = settings()
  if (!grant || !await vacant(pool, grant)) return null
  return { until:grant.until, confirmed:!!await provenEmail(pool,grant,proof) }
}

async function locked<T>(pool: Pool, grant: Invite, work: (client: PoolClient)=>Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    await client.query("SET LOCAL lock_timeout='3s'")
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[key(grant)])
    const result = await work(client)
    await client.query("COMMIT")
    return result
  } catch (e) {
    await client.query("ROLLBACK")
    throw e
  } finally { client.release() }
}

async function issue(pool: Pool, grant: Invite, origin: string, address: string, send: SendAuthEmail) {
  // Only the server-issued random proof can complete enrollment. Resends do
  // not invalidate a delivered message. All copies expire with the grant.
  const token = randomBytes(32).toString("hex")
  const id = "mail_" + sha(token)
  const reserved = await locked(pool,grant,async client => {
    if (!await vacant(client,grant)) return false
    const saved = await client.query(`INSERT INTO auth_verification(id,identifier,value,"expiresAt")
      SELECT $1,$2,$3,to_timestamp($4) FROM auth_verification WHERE identifier=$2
      HAVING count(*)<4 AND (count(*)=0 OR max("createdAt") < clock_timestamp()-interval '60 seconds')`,
      [id,key(grant),address,grant.until])
    return saved.rowCount===1
  })
  if (!reserved) return
  const time = new Date(grant.until*1000).toLocaleTimeString("en-GB",{
    timeZone:"Asia/Tbilisi",hour:"2-digit",minute:"2-digit",
  })
  try {
    await send(renderEmail(address, origin + "/beta/login?enroll=confirm&token=" + token, {
      subject:"დაადასტურე ელფოსტა UNDA-ში",
      preview:"დაადასტურე ელფოსტა და შექმენი პაროლი.",
      title:"დაასრულე რეგისტრაცია",
      intro:"დაადასტურე, რომ ეს ელფოსტა შენ გეკუთვნის. შემდეგ შეიყვანე შენი სახელი და აირჩიე პაროლი.",
      action:"ელფოსტის დადასტურება",
      validity:"რეგისტრაცია დაასრულე თბილისის დროით " + time + "-მდე.",
      detailTitle:"შემდეგი ნაბიჯი",
      details:["შენი ანგარიშით შესვლის შემდეგ შეგიძლია უფასოდ გამოიკვლიო ერთი ბრენდი."],
      notice:"თუ რეგისტრაცია შენ არ დაგიწყია, შეგიძლია ეს წერილი წაშალო.",
    }))
  } catch {
    await pool.query("DELETE FROM auth_verification WHERE id=$1 AND identifier=$2",[id,key(grant)])
    throw new Error("Email delivery failed")
  }
}

function findCookie(req: Request, name: string) {
  const matches = req.headers.get("cookie")?.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="))
  return matches?.length===1 ? matches[0]!.slice(name.length+1) : ""
}
function receipt(token: string, seconds: number) {
  return emailProofName+"="+token+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="+Math.max(0,seconds)
}
const safeHeaders = { "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer",
  "X-Content-Type-Options":"nosniff", "X-Robots-Tag":"noindex, nofollow" }
const result = (status: number) => Response.json({ ok:status===200 },{ status,headers:safeHeaders })

/** Dedicated closed-beta enrollment. Never opens general signup or changes
 * the reviewer login. No account, credential or session on a mail scanner GET. */
export async function betaEmailRequest(req: Request,pool: Pool,origin: string,sendEmail: SendAuthEmail):Promise<Response> {
  try {
    const url = new URL(req.url)
    const action = url.searchParams.get("enroll")
    if (url.pathname!=="/beta/login" || url.searchParams.getAll("enroll").length!==1) return result(404)
    const grant = settings()
    if (action==="confirm" && req.method==="GET") {
      const token = url.searchParams.get("token") ?? ""
      const ok = grant && url.searchParams.size===2 && await provenEmail(pool,grant,token) && await vacant(pool,grant)
      return new Response(null,{status:303,headers:{...safeHeaders,
        Location:origin+"/login?register=1"+(ok?"":"&invalid=1"),
        ...(ok ? {"Set-Cookie":receipt(token,grant!.until-now())} : {}),
      }})
    }
    if (!grant || req.method!=="POST" || url.searchParams.size!==1) return result(403)
    if (req.headers.get("origin")!==origin || (req.headers.has("sec-fetch-site") && req.headers.get("sec-fetch-site")!=="same-origin")) return result(403)
    if (req.headers.get("content-type")?.split(";")[0]!=="application/json") return result(415)
    const raw = await req.text()
    if (raw.length>2048) return result(413)
    let body
    try { body=JSON.parse(raw) } catch { return result(400) }
    if (!body || typeof body!=="object" || Array.isArray(body)) return result(400)
    if (action==="start" && Object.keys(body).length===1) {
      const email = normalize(body.email)
      if (email && sha(email)===grant.addressHash) await issue(pool,grant,origin,email,sendEmail)
      return result(200)
    }
    if (action!=="finish" || Object.keys(body).length!==2) return result(400)
    const name = typeof body.name==="string" ? body.name.trim() : ""
    const password = body.password
    if (name.length<2 || name.length>80 || /[\u0000-\u001f]/.test(name) || typeof password!=="string" ||
        password.length<PASSWORD_MIN_LENGTH || password.length>PASSWORD_MAX_LENGTH) return result(400)
    const token = findCookie(req,emailProofName)
    const email = await provenEmail(pool,grant,token)
    if (!email) return result(403)
    const hash = await hashPassword(password)
    // One transaction, including consumption of the proof. Only verified
    // ownership can choose a password. Never update or link existing users.
    const created = await locked(pool,grant,async client=>{
      if (await provenEmail(client,grant,token)!==email || !await vacant(client,grant)) return false
      const saved=await client.query(`INSERT INTO auth_user(id,email,name,"emailVerified")
        SELECT $1,$2,$3,true WHERE clock_timestamp()<to_timestamp($4) ON CONFLICT DO NOTHING`,
        [grant.id,email,name,grant.until])
      if (saved.rowCount!==1) return false
      await client.query(`INSERT INTO auth_account(id,"userId","providerId","accountId",issuer,password,"updatedAt")
        VALUES ($1,$2,'credential',$2,$3,$4,clock_timestamp())`,[randomUUID(),grant.id,createLocalAccountIssuer("credential"),hash])
      await client.query("DELETE FROM auth_verification WHERE identifier=$1",[key(grant)])
      return true
    })
    if (!created) return result(403)
    await sendEmail(welcomeEmail({email,name},origin,"email")).catch(()=>console.error("Welcome email delivery failed"))
    const response=result(200)
    response.headers.append("Set-Cookie",receipt("",0))
    registered({ getCookie:name=>findCookie(req,name), setCookie:(k,v)=>{
      response.headers.append("Set-Cookie",k+"="+v+"; Path=/; Secure; SameSite=Lax; Max-Age=300")
    }},"email")
    return response
  } catch { return result(503) }
}
