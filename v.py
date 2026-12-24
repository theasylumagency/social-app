"""Run bash v in the reviewed credits branch on unda-prod-01. Default is read-only."""
import importlib.util, os, sys, re, signal, time, socket, resource, fcntl, shutil
from pathlib import Path
SCRIPT=Path(__file__).resolve()
spec=importlib.util.spec_from_file_location('study_release',SCRIPT.with_name('release-study.py'))
s=importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
r,g=s.r,s.g
need=r.require
s.BASE='8575fdfb373292ae81c69adc265ed181240bb49c'
worker=r.WEB.with_name('unda-test-payments.service')
timer='unda-test-payments.timer'
def out(*args): print(*args,flush=True)
def preflight():
    env=r.environment()
    ok=env.get('BILLING_MODE')=='flitt-sandbox'
    mid=env.get('FLITT_TEST_ID','')
    good=bool(re.fullmatch(r'[0-9]{5,12}',mid)) and mid!='1549901' and bool(env.get('FLITT_TEST_KEY'))
    image=bool(env.get('OPENAI_API_KEY','').strip()) and env.get('VISUAL_MODE')!='disabled'
    out('Sandbox',ok,'Flitt',good,'vault',len(env.get('FLITT_VAULT_KEY',''))==64,'BOG key present',bool(env.get('BOG_CLIENT_SECRET')))
    out('Image ready', image,'model override',bool(env.get('OPENAI_IMAGE_MODEL')))
    need(ok and good,'sandbox not ready')
    proof=r.sql("""SELECT count(*) FROM flitt_test_checks q JOIN flitt_test_events e
        ON e.merchant_id=q.merchant_id AND e.order_id=q.id
        WHERE q.scenario='rebill' AND q.receipt='reversed' AND q.callback_seen
        AND e.category='subscription' AND e.processed_at IS NOT NULL AND q.merchant_id='"""+mid+"';")
    out('Rebill verified',int(proof)>0,'worker',r.working(worker).name,r.show(worker.name,'Result'),r.show(timer,'ActiveState'))
    out('Schema',r.sql("SELECT coalesce(max(name),'none') FROM schema_migrations;"),'busy',r.busy())
    site=r.SITE.read_text()
    out('Route anchors',site.count('api/social/schedules|'),site.count(r.FORM),site.count('api/visuals'),site.count('sandbox/credits'))
    out('Flitt worker file',worker.is_file(), 'paths',worker.read_text().count('WorkingDirectory=') if worker.is_file() else 0)
    need(image,'check image settings')
def execute(mode,commit,current):
    need(mode=='check','check only')
    preflight()
if __name__=='__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        need(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu' and socket.gethostname().split('.')[0]=='unda-prod-01','server only')
        with open('/run/lock/unda-public.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            commit=r.git('rev-parse','--verify','HEAD').decode().strip()
            for f in (SCRIPT,SCRIPT.with_name('v'),s.SCRIPT,*s.HELPERS):
                need(f.read_bytes()==r.blob(commit,f.name),'local script changed '+f.name)
            r.git('merge-base','--is-ancestor',s.BASE,commit)
            current=r.working(r.WEB)
            out('CREDITS',current.name,'->',commit[:12])
            execute(sys.argv[1] if len(sys.argv)>1 else 'check',commit,current)
    except Exception as e:
        out('CREDITS_STOP',str(e)[:200] if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
