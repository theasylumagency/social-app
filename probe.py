"""Read-only smoke test for the candidate release, using its intended service environment.
Run from this checkout with sudo python3 probe.py <prepared release prefix>.
"""
from pathlib import Path
import os, re, subprocess, socket, sys

js = r'''
const {Pool}=require("pg")
const {overviewAccounts,overviewActions}=require("./src/infrastructure/postgres/overview-store.ts")
const {readSeries}=require("./src/infrastructure/zernio/brand-overview.ts")
const {createZernioClient}=require("./src/infrastructure/zernio/client.ts")
const {readZernioEnvironment}=require("./src/infrastructure/zernio/environment.ts")
const {shift,utcDate}=require("./src/application/analytics/brand-overview.ts")
const pool = new Pool({connectionString:process.env.DATABASE_URL,options:"-c default_transaction_read_only=on"})
let phase="env"
async function main(){
  const apiKey=process.env.ZERNIO_ANALYTICS_KEY
  if(!apiKey)throw Error("missing report key")
  const base=createZernioClient({...readZernioEnvironment(),apiKey},{timeoutMs:15000})
  const client={request:async input=>{
    if(input.method!=="GET"|| !["metrics/accounts","metrics/insights"].includes(input.path))throw Error("endpoint")
    const label=input.path+" "+input.query.granularity
    try{
      const result=await base.request(input)
      const info=result.data
      console.log("API",label,result.status,Array.isArray(info?.data)?info.data.length:"missing",info?.meta?.stale===true?"stale":"current")
      return result
    }catch(e){console.log("API",label,Number(e.status)||0);throw e}
  }}
  phase="sql"
  const {rows}=await pool.query("SELECT w.owner_user_id AS owner,b.id AS brand FROM social_provider_account_bindings a JOIN brands b ON b.id=a.brand_id JOIN workspaces w ON b.workspace_id=w.id WHERE a.provider='zernio' AND a.connection_status='connected' AND a.binding_status='active' AND a.can_fetch_analytics ORDER BY a.connected_at LIMIT 1")
  if(!rows.length){console.log("NO_ANALYTICS_BINDING");return}
  const {owner,brand}=rows[0]
  const last=shift(utcDate(Date.now()),-1)
  phase="actions"
  await overviewActions(pool,owner,brand,last)
  phase="accounts"
  const accounts=await overviewAccounts(pool,owner,brand)
  const account=accounts.find(a=>a.allowed)
  if(!account){console.log("NO_ELIGIBLE_ACCOUNT");return}
  phase="metrics"
  const report=await readSeries(client,account,shift(last,-59),last)
  const counts=["views","posts","engagement","followers"].map(k=>k+"Days="+report.points.filter(p=>p[k]!=null).length)
  console.log("V2_REPORT_OK",...counts)
}
main().catch(e=>{
  const allowed=["Invalid metrics response","Metrics outside scope","Invalid account report","Invalid Page insights",
    "Unexpected Page day","missing report key","Incomplete account metrics","Invalid time value"]
  console.log("CHECK_FAILED",phase,/^[A-Z0-9_]{4,32}$/.test(e.code||"")?e.code:"-",allowed.includes(e.message)?e.message:"-")
  process.exitCode=1
}).finally(()=>pool.end())
'''

def main():
    if os.getuid()!=0 or os.environ.get('SUDO_USER')!='ubuntu' or socket.gethostname().split('.')[0]!='unda-prod-01':
        sys.exit('Use UNDA production console')
    if len(sys.argv)!=2 or not re.fullmatch('[a-f0-9]{12}',sys.argv[1]):
        sys.exit('Prepared release prefix required')
    os.umask(0o077)
    dest=Path('/srv/unda/releases')/sys.argv[1]
    backup=Path('/var/backups')/('unda-z2-'+sys.argv[1])
    cfg=backup/'next-env'
    if any(path.is_symlink() or path.stat().st_uid!=0 for path in (dest,backup,cfg)) or not (dest/'.next/BUILD_ID').is_file():
        sys.exit('Unexpected release')
    if not (backup/'commit').read_text().startswith(sys.argv[1]):
        sys.exit('Incorrect release')
    result=subprocess.run(['/usr/bin/systemd-run','--quiet','--pipe','--collect','--wait','--uid=unda',
        '--working-directory='+str(dest),'-p','EnvironmentFile='+str(cfg),'-p','NoNewPrivileges=true','-p','LimitCORE=0',
        '-p','ProtectSystem=strict','-p','PrivateTmp=true','-p','Environment=NODE_ENV=production',
        '/usr/local/bin/node','--require','tsx/cjs','-e',js],capture_output=True,timeout=100)
    for line in result.stdout.decode(errors='replace').splitlines():
        if line.startswith(('V2_REPORT_OK ','API metrics/','CHECK_FAILED ','NO_ANALYTICS_BINDING','NO_ELIGIBLE_ACCOUNT')):
            print(line[:160])
    if result.returncode:
        match=re.search(rb'\b(ERR_[A-Z_]+|MODULE_NOT_FOUND|EACCES|EPERM|ENOENT)\b',result.stderr)
        print('PROBE_FAILED',match.group().decode() if match else result.returncode)
        sys.exit(1)
if __name__=='__main__':
    main()
