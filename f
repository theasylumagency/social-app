#!/bin/bash
# Read-only Facebook initiation diagnostic. Never emit OAuth values or identifiers.
set -euo pipefail
exec sudo python3 -I - <<'PY'
import importlib.util,os,re,socket,sys,resource,pwd,subprocess
from pathlib import Path
resource.setrlimit(resource.RLIMIT_CORE,(0,0))
if os.geteuid()!=0 or os.environ.get('SUDO_USER')!='ubuntu' or socket.gethostname().split('.')[0]!='unda-prod-01':
    sys.exit(1)
os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
spec=importlib.util.spec_from_file_location('release',Path.cwd()/'release-offers.py')
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
head=r.git('rev-parse','HEAD').decode().strip()
for f in ('f','release-offers.py'):
    r.require((Path.cwd()/f).read_bytes()==r.blob(head,f),'local change')
live=r.working(r.WEB)
r.validate(live)
print('Release',live.name)
print('Pilot attempts UTC, channel, state, elapsed ms, context')
print(r.sql("""BEGIN READ ONLY;
SELECT to_char(i.created_at AT TIME ZONE 'UTC','HH24:MI:SS'),requested_channel,flow_step,
round(extract(epoch FROM i.updated_at-i.created_at)*1000),provider_context_ciphertext IS NOT NULL
FROM social_connection_intents i JOIN brands b ON b.id=i.brand_id
WHERE i.created_at>now()-interval '4 hours' AND EXISTS (SELECT 1 FROM sandbox_checkouts c
WHERE c.workspace_id=b.workspace_id AND c.merchant_id='pilot' AND c.state='approved')
ORDER BY i.created_at DESC LIMIT 12; COMMIT;"""))
print('FB binding counts by status')
print(r.sql("""BEGIN READ ONLY;
SELECT binding_status,connection_status,count(*) FROM social_provider_account_bindings
WHERE channel='facebook' GROUP BY 1,2; COMMIT;"""))
script=r"""
const {createZernioClient}=require('./src/infrastructure/zernio/client.ts')
const {readZernioEnvironment}=require('./src/infrastructure/zernio/environment.ts')
const client=createZernioClient(readZernioEnvironment(),{maxResponseBytes:4000000})
const safe=x=>typeof x==='string'&&/^[a-z][a-z_]{1,45}$/.test(x)?x:'-'
const ob=x=>{try{return typeof x==='string'?JSON.parse(x):x}catch{return null}}
async function run(){
 const {data}=await client.request({method:'GET',path:'logs',query:{type:'api_request',search:'connections',fromDate:new Date(Date.now()-4*3600000).toISOString(),limit:'25',include:'bodies'}})
 console.log('LOG_COUNT',data.data.length)
 for (const row of data.data){
  const body=ob(row.requestBody),res=ob(row.responseBody)
  const path=String(row.path||row.pathPattern||row.endpoint||'').split('?')[0]
  if(!/\/connections\/?$/.test(path)||row.method!=='POST')continue
  const channel=safe(body?.platform??row.platform??res?.platform)
  if(!['facebook','linkedin','-'].includes(channel))continue
  const error=res?.error
  const words=new Set((String(error?.message||row.errorMessage||'').toLowerCase().match(/[a-z]+/g)||[]).filter(w=>['card','required','profile','connections','scopes','limit','payment','permission','disabled','redirect','url','platform','invalid','account','billing','facebook','upgrade','reached','quota','already','plan','business','verified','workspace','restriction','maintenance','users','blocked','pending','trial','missing','authorized','analytics','posting','app','error','available','over','allowed','method','connect','active','duplicate','failed','access','expired','accounts','maximum','subscription','unsupported','field','configuration','exceeded','request','oauth','domain','suspended','feature','paused','service','reauth','contact','support','blocked','restricted','only','mode','enabled'].includes(w)))
  console.log(new Date(row.createdAt).toISOString().slice(11,19),channel,Number(row.statusCode),safe(row.errorCode),safe(error?.code),safe(error?.param),safe(res?.status))
  if(words.size)console.log('TAGS',...words)
  if(channel==='facebook' && res?.authUrl){
    try{
      const u=new URL(res.authUrl)
      console.log('LOGIN',u.protocol==='https:', ['www.facebook.com','facebook.com','m.facebook.com','zernio.com','api.zernio.com','business.facebook.com','accountscenter.facebook.com','www.instagram.com','auth.zernio.com','connect.zernio.com','app.zernio.com','developers.facebook.com'].includes(u.hostname)?u.hostname:'other',res.authUrl.length,
      'profile',body?.profileId===res.profileId,'id',/^[A-Za-z0-9_-]{1,160}$/.test(res.id||''))
    }catch{console.log('LOGIN redacted')}
  }
 }
}
run().catch(e=>{console.log('READ_ERROR',safe(e.code),Number(e.status));process.exitCode=1})
"""
env=r.environment()
owner=pwd.getpwnam('unda')
child={k:env[k] for k in ('BETTER_AUTH_URL','ZERNIO_API_KEY','ZERNIO_API_BASE_URL') if k in env}
child.update(PATH=os.environ['PATH'],HOME=owner.pw_dir,LANG='C.UTF-8',NODE_ENV='production')
p=subprocess.run(['node','--import','tsx','-e',script],cwd=live,env=child,user=owner.pw_uid,group=owner.pw_gid,extra_groups=[],
stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=35)
for l in p.stdout.decode().splitlines():
    if re.fullmatch(r'[a-zA-Z0-9._: -]{1,240}',l):print(l)
print('FB_AUDIT',p.returncode)
PY
