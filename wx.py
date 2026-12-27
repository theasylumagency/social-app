"""Read-only experiment. Use an isolated candidate tree; no changes to the release."""
import importlib.util,os,sys,socket,pwd,subprocess,pathlib,re,tempfile,shutil
from pathlib import Path
base=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("release",base/"release-offers.py")
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
def require(b):
    if not b: raise SystemExit("WX prerequisite unavailable")
mode=sys.argv[1]
require(socket.gethostname().split('.')[0]=='unda-prod-01' and os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu')
require(re.fullmatch('[ia-z0-9]{1,4}',mode))
live=r.working(r.WEB)
require(live==r.ROOT/'6360a47b4ac8')
e=r.environment()
require(e.get('META_TRIAL_OWNER_ID') and e.get('UNDA_ACCESS_MODE')=='closed-beta')
acct=pwd.getpwnam('unda')
env=dict(PATH='/usr/local/bin:/usr/bin:/bin',HOME=acct.pw_dir,USER='unda',LOGNAME='unda',LANG='C.UTF-8',NODE_ENV='production',
         DATABASE_URL='postgresql:///unda?host=/var/run/postgresql',PGUSER='unda',PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=1500')
for k in ('UNDA_ACCESS_MODE','META_TRIAL_OWNER_ID','BILLING_MODE','SOCIAL_PUBLISHING_ENABLED','SOCIAL_CREATIVE_DIRECTOR_STYLE','SOCIAL_CREATIVE_TEAM_ENABLED','SOCIAL_CREATIVE_ENABLED','OPENAI_BRAND_MODEL','OPENAI_PLANNING_MODEL','OPENAI_POST_PLANNER_MODEL','OPENAI_POST_WRITER_MODEL','OPENAI_POST_REVIEW_MODEL','OPENAI_CREATIVE_MODEL','OPENAI_CREATIVE_DIRECTOR_MODEL','OPENAI_CREATIVE_CRITIC_MODEL','OPENAI_STUDY_HARD_MODEL','OPENAI_STUDY_MODEL'):
    if k in e: env[k]=e[k]
env["WX_VERIFIED"]="yes" if e.get("META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED")=="true" else "no"
work=Path('/run/unda-week-simulation-20261228-v2')
if mode=="run":
    value=input("Target range and two labels: ")
    require(re.fullmatch(r"[1-9]-[1-9] [a-zA-Z-]{2,22} [a-zA-Z-]{2,22}",value))
    env["WX_PARAMS"]=value
    work.mkdir(mode=0o700,exist_ok=False)
    os.chown(work,acct.pw_uid,acct.pw_gid)
if mode not in ("i","test"):
    require(work.resolve()==work and work.is_dir() and work.stat().st_uid==acct.pw_uid and work.stat().st_mode&0o777==0o700)
    if mode=="done":
        shutil.rmtree(work)
        print("WX removed temporary simulation")
        sys.exit()
env["WX_TMP"]=str(work)
if mode in ("run","go"):
    require(bool(e.get('OPENAI_API_KEY')))
    env['OPENAI_API_KEY']=e['OPENAI_API_KEY']
buf=Path(tempfile.mkdtemp(prefix='.week-eval-',dir=r.ROOT))
try:
    (buf/'node_modules').symlink_to(live/'node_modules')
    # Candidate code only, never write to a release or start its workers.
    archive = r.git('archive','--format=tar','HEAD','src')
    subprocess.run(['tar','-xf','-','--no-same-owner','-C',str(buf)],input=archive,check=True)
    for name in list(env):
        if name.startswith('OPENAI_') and name.endswith('_MODEL'):
            env[name]='gpt-6.3-astra'
    for role in ('PLANNING','POST_PLANNER','POST_REVIEW','POST_WRITER','CREATIVE','CREATIVE_DIRECTOR','CREATIVE_CRITIC','STUDY_HARD','STUDY'):
        env['OPENAI_'+role+'_MODEL']='gpt-6.3-astra'
    for name in ('tsconfig.json','package.json'):
        shutil.copyfile(live/name,buf/name)
    for name in ('wx.mts','wx-run.mts','wx-input.mts'):
        if (base/name).is_file():
            (buf/name).write_bytes(r.blob('HEAD',name))
    os.chmod(buf,0o755)
    p=subprocess.run(['/usr/local/bin/node','--import','tsx','wx.mts',mode],cwd=buf,user=acct.pw_uid,group=acct.pw_gid,extra_groups=[],
                     env=env,stderr=subprocess.PIPE,timeout=2100)
    if p.returncode:
        for x in p.stderr.decode(errors='replace').splitlines():
            if re.match(r'^(?:SyntaxError|TypeError|ReferenceError|Error|error:|node:internal)',x):print(re.sub("[^0-9a-zA-Z:_ .-]"," ",x)[:110])
        raise SystemExit('WX stopped')
finally: shutil.rmtree(buf)
