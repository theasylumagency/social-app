"""Read-only experiment. Reuse the running code; no changes to the release."""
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
if mode=='run':
    require(bool(e.get('OPENAI_API_KEY')))
    env['OPENAI_API_KEY']=e['OPENAI_API_KEY']
buf=Path(tempfile.mkdtemp(prefix='.week-eval-',dir=r.ROOT))
try:
    for name in ('node_modules','src'):
        (buf/name).symlink_to(live/name)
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
