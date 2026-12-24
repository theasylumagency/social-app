"""UNDA social connections and independent provider account refresh. bash z check|ship|verify|rollback."""
from pathlib import Path
import fcntl,importlib.util,os,re,resource,signal,socket,sys,time
path=Path(__file__).resolve()
def load():
    spec=importlib.util.spec_from_file_location('annual',path.with_name('v.py'))
    v=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(v)
    return v
v=load()
s,g,r,need=v.s,v.g,v.r,v.need
s.BASE='4b23fe0444e45ccfc146d3960d53d9e9f8537bda'
def out(*args):print(*args,flush=True)
oldname='ece6eca2576b'
unit=r.WEB.with_name('unda-account-events.service')
clock=unit.with_suffix('.timer')
hook='scripts/account-sync.py'
tick='scripts/account-webhooks.mts'
def source(folder):
    return ("""[Unit]
Description=UNDA verified social account status
After=unda-accounts.service
[Service]
Type=oneshot
User=unda
Group=unda
WorkingDirectory="""+str(folder)+"""
ExecStart=/usr/bin/python3 -I scripts/account-sync.py
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
LimitCORE=0
TimeoutStartSec=90
""").encode()
timer=b"""[Unit]
Description=Check pending UNDA account status changes
[Timer]
OnActiveSec=30s
OnUnitInactiveSec=30s
AccuracySec=3s
[Install]
WantedBy=timers.target
"""
def stats():
    out('ACCOUNT_RECEIPTS')
    out(r.sql("""BEGIN READ ONLY;
      SELECT e.event_type,e.status,e.processing_attempts,coalesce(b.channel,'unknown'),
        coalesce(b.connection_status,'unbound'),count(*) FROM social_provider_webhook_events e
      LEFT JOIN social_provider_account_bindings b ON b.provider=e.provider AND b.provider_account_ref=e.payload#>>'{data,object,id}'
      WHERE e.provider='zernio' AND e.event_type IN ('account.connected','account.disconnected')
      AND e.received_at>now()-interval '24 hours' GROUP BY 1,2,3,4,5 ORDER BY 1,2; COMMIT;"""))
def checks(directory):
    v.routes(directory)
    need(r.environment().get('SOCIAL_PUBLISHING_ENABLED','false')=='false','publishing flag')
    for net in ('facebook','instagram','linkedin'):
        need(r.probe('/api/social/connections/'+net,'http_code','-d','{}','-H','Origin: '+r.ORIGIN,'-H','Content-Type: application/json')=='401','authentication '+net)
    out('SOCIAL_SIGN_IN OK, publishing off')
def expected(folder):
    return {unit:source(folder),clock:timer}
def enabled(folder):
    for fn,content in expected(folder).items():
        need(fn.is_file() and not fn.is_symlink() and fn.read_bytes()==content,'unit drift')
    need(r.show(clock.name,'ActiveState')=='active' and r.show(unit.name,'Result')=='success','refresh failed')
def clean(folder):
    if clock.is_file() and clock.read_bytes()==timer:
        r.run('systemctl','disable','--now',clock.name)
    if unit.is_file() and unit.read_bytes()==source(folder):
        r.run('systemctl','stop',unit.name)
    for fn,content in expected(folder).items():
        if fn.is_file() and not fn.is_symlink() and fn.read_bytes()==content:fn.unlink()
    r.run('systemctl','daemon-reload')
def setup(folder):
    for fn,content in expected(folder).items():
        need(not os.path.lexists(fn),'unit already exists')
        with fn.open('xb') as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
    r.run('systemctl','daemon-reload')
    r.run('systemctl','start',unit.name,timeout=100)
    r.run('systemctl','enable','--now',clock.name)
    enabled(folder)
def main(mode):
    need(mode in ('check','ship','verify','rollback','prepare'),'mode')
    head=r.git('rev-parse','--verify','HEAD').decode().strip()
    for fn in [path,path.with_name('z'),v.SCRIPT,s.SCRIPT,*s.HELPERS]:
        need(fn.read_bytes()==r.blob(head,fn.name),'script mismatch')
    r.git('merge-base','--is-ancestor',s.BASE,head)
    need(not r.git('diff','--no-renames','--diff-filter=DT','--name-only',s.BASE,head),'unexpected removal')
    files=[]
    for fn in r.git('diff','--name-only',s.BASE,head).decode().splitlines():
        if fn in ('z','z.py') or fn.startswith('docs/'):continue
        need(s.ALLOWED.fullmatch(fn) and fn not in r.HOST_OWNED and '..' not in Path(fn).parts and not fn.startswith('db/'),'unplanned file '+fn)
        need(r.git('--literal-pathspecs','ls-tree',head,'--',fn).startswith(b'100644 blob '),'type')
        files.append(fn)
    need(set([tick,hook,'src/infrastructure/zernio/connect.ts','src/app/admin/credit-cost.tsx','src/worker/account-webhooks.ts']).issubset(files),'incomplete')
    current=r.working(r.WEB)
    target=r.ROOT/head[:12]
    save=r.BACKUPS/('unda-social-'+target.name)
    out('SOCIAL',current.name,'->',target.name,len(files),'files')
    need(current.name in [oldname,head[:12]],'live version changed')
    need('# BEGIN UNDA PRIVATE RULE' in r.SITE.read_text() and '$unda_launch_block' in r.SITE.read_text(),'IP rule')
    need(v.schema() and r.environment().get('UNDA_VISUAL_PILOT_EMAILS'),'pilot expected')
    g.inspect_site(current,True)
    checks(current)
    stats()
    if mode=='verify' or (mode=='ship' and current==target):
        need(current==target,'version')
        enabled(current)
        out('SOCIAL_VERIFIED',current.name)
        return
    if mode=='rollback':
        need(current==target and (save/'commit').read_text()==head,'checkpoint')
        s.host_unchanged(save,'next-')
        need(v.worker.read_bytes()==(save/'next-pay').read_bytes(),'payments drift')
        old=Path((save/'previous').read_text())
        r.validate(old)
        clean(target)
        v.switch(save,current,old,False)
        out('SOCIAL_RESTORED',old.name)
        return
    for fn in (unit,clock):
        need(not os.path.lexists(fn) and r.show(fn.name,'LoadState')=='not-found','existing unit')
    v.check_sources(current,files)
    r.connection(current)
    if mode=='check':return
    if not os.path.lexists(save):
        need(not os.path.lexists(target),'missing checkpoint')
        r.TESTS=['tests/'+name+'.test.mts' for name in ('credit-cost','image-costs','pilot-controls','visuals-ui','credit-controls','registration-plans')]
        r.stage(current,target,save,head,files,app_only=True)
    need(save.is_dir() and not save.is_symlink() and save.stat().st_uid==0 and (save/'commit').read_text()==head,'checkpoint')
    need((save/'previous').read_text()==str(current),'previous')
    r.validate(target)
    for fn in files:need((target/fn).read_bytes()==r.blob(head,fn),'changed '+fn)
    need(r.app('/usr/bin/python3','-I',target/hook,'check').strip()==b'ACCOUNT_ENV_OK','worker setup')
    s.host_unchanged(save,'')
    oldjob=r.working(v.worker)
    job=v.worker.read_text()
    need(oldjob==current and job.count('WorkingDirectory='+str(oldjob)+'\n')==1,'test job path')
    (save/'pay').write_text(job)
    (save/'worker-prev').write_text(str(oldjob))
    (save/'next-pay').write_text(job.replace('WorkingDirectory='+str(oldjob)+'\n','WorkingDirectory='+str(target)+'\n'))
    if mode=='prepare':return
    g.ready()
    r.migrate(target,save) # backs up and verifies the existing schema, no new migrations
    r.data_check(target,save)
    v.check_sources(current,files)
    s.host_unchanged(save,'')
    need(v.worker.read_bytes()==(save/'pay').read_bytes(),'payments drift')
    v.switch(save,current,target,True)
    try:
        checks(target)
        setup(target)
    except BaseException:
        out('SOCIAL_RECOVERING')
        try:clean(target)
        finally:v.switch(save,target,current,False)
        raise
    stats()
    out('SOCIAL_LIVE',target.name,'account sync active')
if __name__=='__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        need(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu' and socket.gethostname().split('.')[0]=='unda-prod-01','server only')
        with open('/run/lock/unda-public.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            main(sys.argv[1] if len(sys.argv)==2 else 'check')
    except Exception as e:
        out('SOCIAL_STOP',str(e)[:140] if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
