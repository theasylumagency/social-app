"""Read-only diagnostics for view counts on the owner's most recent active photo Story."""
import importlib.util,os,subprocess,sys,resource,re,pwd,socket
from pathlib import Path

def main():
    assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu' and socket.gethostname().split('.')[0]=='unda-prod-01'
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
    here=Path(__file__).resolve()
    spec=importlib.util.spec_from_file_location('reader',here.with_name('release-offers.py'))
    r=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(r)
    live=r.working(r.WEB)
    r.validate(live)
    head=r.git('rev-parse','HEAD').decode().strip()
    base='2063964d22060e156cd74efdec37b80778c070a1'
    assert live.name==base[:12] and r.git('rev-parse','HEAD^').decode().strip()==base
    for name in ['src/infrastructure/meta/facebook.ts','src/infrastructure/meta/pilot.ts','src/infrastructure/zernio/connection-context.ts']:
        assert (live/name).read_bytes()==r.blob(base,name)
    for name in ['sq','story-check.py','story-check.mjs','release-offers.py']:
        assert here.with_name(name).read_bytes()==r.blob(head,name)
    env=r.environment()
    keys=('META_APP_SECRET','META_TRIAL_ENABLED','META_TRIAL_PAGE_ID','META_TRIAL_BRAND_ID','META_TRIAL_OWNER_ID',
          'META_TRIAL_KEY','BETTER_AUTH_URL','SOCIAL_PUBLISHING_ENABLED','BILLING_MODE','UNDA_ACCESS_MODE')
    child={k:env[k] for k in keys if k in env}
    assert child['UNDA_ACCESS_MODE']=='closed-beta'
    user=pwd.getpwnam('unda')
    child.update(PATH=os.environ['PATH'],HOME=user.pw_dir,LANG='C.UTF-8',PGOPTIONS='-c default_transaction_read_only=on')
    task=subprocess.run(['node','--import','tsx','--input-type=module'],input=r.blob(head,'story-check.mjs'),cwd=live,env=child,
          user=user.pw_uid,group=user.pw_gid,extra_groups=[],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=55)
    for line in task.stdout.decode().splitlines():
        if re.fullmatch(r'FB_(VIEW|REACH|RESULTS|CHECK|RECEIPT) [0-9A-Z _-]{1,64}',line):
            print(line,flush=True)
    assert task.returncode==0

if __name__=='__main__':
    try:main()
    except Exception:
        print('FB_CHECK FAILED')
        sys.exit(1)
