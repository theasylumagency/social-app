import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Pool } from "pg"
import { betaMember } from "../src/lib/auth/beta"
import { inviteDeadline } from "../src/lib/auth/beta-invite"
import { createAuth } from "../src/lib/auth/create-auth"

test("one verified invited Google identity, server-side binding, one durable ID", { skip: !process.env.DATABASE_URL }, async t => {
  const names = ["UNDA_ACCESS_MODE", "UNDA_ADMIN_EMAILS", "UNDA_VISUAL_PILOT_EMAILS", "UNDA_BETA_GOOGLE_INVITE", "UNDA_BETA_MEMBER_IDS", "META_TRIAL_OWNER_ID"]
  const saved = names.map(k=>[k,process.env[k]] as const)
  for (const key of names) delete process.env[key]
  const originalFetch = globalThis.fetch
  t.after(()=>{
    for (const [name,value] of saved) if (value !== undefined) process.env[name] = value
      else delete process.env[name]
    globalThis.fetch = originalFetch
  })
  const schema = "inv_" + randomUUID().replaceAll("-", "")
  const connectionString = process.env.DATABASE_URL!
  const admin = new Pool({connectionString})
  await admin.query("CREATE SCHEMA "+schema)
  const pool = new Pool({connectionString,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  await pool.query(await readFile(new URL("../db/migrations/0003_auth.sql",import.meta.url),"utf8"))
  const now = Math.floor(Date.now()/1000)
  const email = "invited@example.test"
  const hash = (s:string)=>createHash("sha256").update(s).digest("hex")
  const nonce = randomBytes(32).toString("hex")
  const id = "beta_google_"+hash("unda:beta:google:v1:"+nonce+":"+hash(email))
  const config = (start=now,end=now+1800)=>["v1",start,end,hash(email),nonce].join(":")
  const configure = (value=config())=>{process.env.UNDA_BETA_GOOGLE_INVITE=value}
  const count = async()=>Number((await pool.query("SELECT count(*) FROM auth_user")).rows[0].count)
  process.env.UNDA_ACCESS_MODE = "closed-beta"
  process.env.UNDA_BETA_MEMBER_IDS = "owner"
  assert.equal(await inviteDeadline(pool),null)
  configure()
  assert.equal(await inviteDeadline(pool),null)
  process.env.UNDA_BETA_MEMBER_IDS = "owner,"+id
  for(const invalid of [config(now+600,now+900),config(now-60,now),config(now,now+3601),config()+":extra",config()+"\n","wrong"]){
    configure(invalid)
    assert.equal(await inviteDeadline(pool),null)
  }
  configure()
  for(const k of ["UNDA_ADMIN_EMAILS","UNDA_VISUAL_PILOT_EMAILS"]) {
    process.env[k] = "other@example.test, "+email.toUpperCase()
    assert.equal(await inviteDeadline(pool),null)
    delete process.env[k]
  }
  process.env.META_TRIAL_OWNER_ID=id
  assert.equal(await inviteDeadline(pool),null)
  delete process.env.META_TRIAL_OWNER_ID
  assert.equal(await inviteDeadline(pool),now+1800)

  const origin="http://localhost:3000"
  let verified=true, address=email, subject="test-subject"
  const mail:string[]=[]
  const auth=createAuth({pool,origin,secret:randomBytes(48).toString("hex"),sendEmail:async msg=>{mail.push(msg.to)},
    providers:{google:{clientId:"test",clientSecret:"fake-only",requireEmailVerification:true,
      getUserInfo:async()=>({user:{name:"Invite",email:address,emailVerified:verified},data:{
        sub:subject,email:address,email_verified:verified,iss:"https://accounts.google.com",
        aud:"test",azp:"test",exp:now+3600,iat:now,name:"Invite",given_name:"Invited",family_name:"Tester",picture:""
      }})}}})
  globalThis.fetch=async input=>{
    assert.equal(String(input),"https://oauth2.googleapis.com/token")
    return Response.json({access_token:"mock-only",token_type:"Bearer",expires_in:3600})
  }
  let counter=0
  async function start(enroll=true){
    const address="192.0.2."+(++counter)
    const cookies=new Map<string,string>()
    const headers=()=>new Headers({origin,"content-type":"application/json","x-forwarded-for":address,
      cookie:[...cookies].map(([k,v])=>k+"="+v).join("; ")})
    async function request(path:string,body?:Record<string,unknown>){
      const response=await auth.handler(new Request(origin+"/api/auth"+path,{
        headers:headers(),...(body?{method:"POST",body:JSON.stringify(body)}:{})}))
      for(const value of response.headers.getSetCookie()){
        const item=value.split(";")[0]!, eq=item.indexOf("=")
        if(/Max-Age=0/i.test(value))cookies.delete(item.slice(0,eq))
        else cookies.set(item.slice(0,eq),item.slice(eq+1))
      }
      return response
    }
    const res=await request("/sign-in/social",{provider:"google",callbackURL:"/cabinet",newUserCallbackURL:"/research",
      requestSignUp:true,errorCallbackURL:"/login",additionalData: {betaRegistration:enroll, email, emailVerified:true, id:"owner",
        serverContext:{undaGoogleRegistration:hash("unda:invite:"+config())}}})
    assert.equal(res.status,200)
    const state=new URL((await res.json()).url).searchParams.get("state")!
    assert.ok(state)
    return {
      async complete(){return (await request("/callback/google?code=test&state="+encodeURIComponent(state))).headers.get("location")},
      async session(){return auth.api.getSession({headers:headers()})}
    }
  }
  const expectBlocked=async (client:Awaited<ReturnType<typeof start>>)=>{
    assert.notEqual(await client.complete(),"/research")
    assert.equal(await client.session(),null)
  }
  await expectBlocked(await start(false))
  address="different@example.test"
  await expectBlocked(await start())
  address=email
  verified=false
  await expectBlocked(await start())
  verified=true
  const abandoned=await start()
  configure(config(now-200,now-1))
  await expectBlocked(abandoned)
  configure()
  const changed=await start()
  process.env.UNDA_ADMIN_EMAILS=email
  await expectBlocked(changed)
  delete process.env.UNDA_ADMIN_EMAILS
  assert.equal(await count(),0)
  assert.deepEqual(mail,[])
  const first=await start(), second=await start()
  assert.equal(await first.complete(),"/research")
  assert.equal((await first.session())?.user.id,id)
  assert.equal(await inviteDeadline(pool),null)
  await expectBlocked(second)
  assert.notEqual(await first.complete(),"/research")
  assert.equal(await count(),1)
  assert.deepEqual(mail,[email])
  delete process.env.UNDA_BETA_GOOGLE_INVITE
  assert.ok(betaMember(id))
  subject="different-google-subject"
  await expectBlocked(await start(false))
  subject="test-subject"
  const reentry=await start(false)
  assert.equal(await reentry.complete(),"/cabinet")
  assert.equal((await reentry.session())?.user.id,id)
  assert.equal((await pool.query("SELECT * FROM auth_account")).rowCount,1)
  assert.deepEqual(mail,[email])
  process.env.UNDA_BETA_MEMBER_IDS="owner"
  assert.equal(await reentry.session(),null)
})
