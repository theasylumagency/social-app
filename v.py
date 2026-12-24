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
    if len(sys.argv)>2 and re.fullmatch('[a-z0-9]{3,24}',sys.argv[2]):
        import ipaddress
        address=r.sql("""SELECT a."ipAddress" FROM auth_session a JOIN auth_user u ON a."userId"=u.id
             WHERE u."emailVerified" AND a."expiresAt">now() AND lower(u.email)='"""+sys.argv[2]+"""@unda.pro'
             ORDER BY a."createdAt" DESC LIMIT 1""")
        try:
            ip=ipaddress.ip_address(address)
            out('Verified session IPv4',str(ip) if ip.is_global and ip.version==4 else 'not exact IPv4')
        except ValueError: out('No recorded IP')
        try:
            local=r.run('ip','-o','addr','show').decode()
            resolved=socket.getaddrinfo('app.unda.pro',443,type=socket.SOCK_STREAM)
            out('Direct origin DNS',all((' '+item[4][0]+'/') in local for item in resolved),
                'proxy header config',bool(re.search(r'(?m)^\s*(?:set_real_ip_from|real_ip_header)\s',r.run('nginx','-T').decode())))
        except Exception: out('Inspect DNS separately')
    need(image,'check image settings')
MIGRATIONS=['0040_credit_wallet.sql','0041_credit_payments.sql','0042_draft_visuals.sql','0043_pilot.sql']
SUITE=['tests/'+n+'.test.mts' for n in ('registration-plans','admin-console','study-screen','briefing','visuals','visuals-ui','credit-controls','pilot-controls','image-costs','visual-wallet','research-report')]
def manifest(commit):
    need(not r.git('diff','--no-renames','--diff-filter=DT','--name-only',s.BASE,commit),'unexpected deletions')
    changes=r.git('diff','--name-only',s.BASE,commit).decode().splitlines()
    files=[]
    for name in changes:
        if name in ('v','v.py') or name.startswith('docs/'): continue
        need(s.ALLOWED.fullmatch(name) and name not in r.HOST_OWNED and '..' not in Path(name).parts and '.env' not in name,'unknown path '+name)
        need(r.git('--literal-pathspecs','ls-tree',commit,'--',name).startswith(b'100644 blob '),'type '+name)
        files.append(name)
    need([n for n in files if n.startswith('db/')] == ['db/migrations/'+m for m in MIGRATIONS],'unexpected migrations')
    need('scripts/flitt/maintenance.mts' in files and 'scripts/check-credits.mts' in files,'missing scripts')
    return sorted(set(files+SUITE+s.FIXTURES+['tests/short-study-fixture.ts']))
def check_sources(current,files):
    s.no_drift(current,files)
    job='scripts/flitt/maintenance.mts'
    need((current/job).read_bytes()==r.blob(s.BASE,job),'maintenance source drift')
    need(worker.is_file() and not worker.is_symlink() and worker.stat().st_uid==0,'payment service location')
    need(r.show(timer,'ActiveState')=='active','payment timer')
    need('scripts/flitt/maintenance.mts' in worker.read_text(),'payment service command')
def data_probe(folder):
    import subprocess,pwd
    env=r.environment()
    keys=('DATABASE_URL','NODE_ENV','BILLING_MODE','USER','LOGNAME','FLITT_TEST_ID','FLITT_TEST_KEY','FLITT_VAULT_KEY','OPENAI_API_KEY','OPENAI_IMAGE_MODEL','VISUAL_MODE','OPENAI_IMAGE_QUALITY')
    child={k:env[k] for k in keys if k in env}
    child.update({k:v for k,v in env.items() if re.fullmatch('PG[A-Z]+',k)})
    owner=pwd.getpwnam('unda')
    child.update(PATH=os.environ['PATH'],HOME=owner.pw_dir,LANG='C.UTF-8')
    p=subprocess.run(['node','--import','tsx','scripts/check-credits.mts'],cwd=folder,env=child,user=owner.pw_uid,group=owner.pw_gid,
               extra_groups=[],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=90)
    for l in p.stdout.decode().splitlines():
        if re.fullmatch('CREDITS_[A-Z_]+(?:=[0-9]+)?',l):out(l)
    need(p.returncode==0 and b'CREDITS_CHECK_OK' in p.stdout,'credit probe')
def schema():
    names=r.sql('SELECT name FROM schema_migrations').splitlines()
    need(s.migrated(),'short study migration')
    need(not [x for x in names if x[:4] in [n[:4] for n in MIGRATIONS] and x not in MIGRATIONS],'migration conflict')
    done=[m for m in MIGRATIONS if m in names]
    need(len(done) in (0,len(MIGRATIONS)),'partial migration')
    return bool(done)
def migrate(release,backup):
    r.migrate(release,backup)
    if not schema():
        sql="BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';\n"
        for m in MIGRATIONS:
            sql+=(release/'db/migrations'/m).read_text()+"\nINSERT INTO schema_migrations(name) VALUES ('"+m+"');\n"
        r.sql(sql+"COMMIT;",timeout=300)
    need(schema(),'ledger missing')
    out('CREDITS_SCHEMA OK')
def routes(folder):
    need(r.working(worker)==folder and r.show(timer,'ActiveState')=='active','test worker')
    need(r.environment().get('BILLING_MODE')=='flitt-sandbox','sandbox')
    need(r.probe('/cabinet?tab=usage','redirect_url').startswith(r.ORIGIN+'/login?next='),'usage sign in')
    need(r.probe('/payment/result?section=credits','redirect_url')==r.ORIGIN+'/cabinet?tab=usage&credit=result','return')
    for op in ['list','asset']:
        need(r.probe('/cabinet/brand?visual='+op)=='401','visual read '+op)
    for url in ['/sandbox/manage?section=credits','/cabinet/brand?visual=generate','/cabinet/brand?visual=attach']:
        res=r.probe(url,'http_code','-d','','-H','Origin: '+r.ORIGIN)
        need(res=='401','unauthorized post '+url+' '+res)
    need(r.probe('/sandbox/manage?section=credits','http_code','-d','','-H','Origin: https://example.invalid')=='403','credit origin')
    out('CREDITS_ROUTES OK')
def switch(backup,old,new,forward):
    def install(target,go):
        r.install((backup/('next-pay' if go else 'pay')).read_bytes(),worker,worker)
        g.restart(backup,target,go)
        need(r.working(worker)==target if go else r.working(worker)==Path((backup/'worker-prev').read_text()),'payments service path')
        r.run('systemctl','start',timer)
        if go: routes(target)
    signal.pthread_sigmask(signal.SIG_BLOCK,[signal.SIGINT,signal.SIGHUP,signal.SIGTERM])
    r.run('systemctl','stop',timer)
    try:
        for _ in range(60):
            if r.show(worker.name,'ActiveState')=='inactive':break
            time.sleep(1)
        need(r.show(worker.name,'ActiveState')=='inactive','payments worker busy')
        g.ready()
        try: install(new,forward)
        except BaseException as error:
            out('CREDITS_RESTORE',old.name,str(error)[:120] if type(error) is RuntimeError else type(error).__name__)
            install(old,not forward)
            raise
    finally:
        r.run('systemctl','start',timer)
def execute(mode,commit,current):
    need(mode in ['check','prepare','ship','verify','rollback'],'usage: bash v check|prepare|ship|verify|rollback')
    release=r.ROOT/commit[:12]
    backup=r.BACKUPS/('unda-credits-'+release.name)
    files=manifest(commit)
    preflight()
    g.inspect_site(current,True)
    if mode=='verify' or mode=='ship' and current==release:
        need(current==release and schema(),'version')
        routes(release)
        data_probe(release)
        out('CREDITS_VERIFIED',release.name)
        return
    if mode=='rollback':
        need(current==release and (backup/'commit').read_text()==commit,'checkpoint')
        s.host_unchanged(backup,'next-')
        need(worker.read_bytes()==(backup/'next-pay').read_bytes(),'job drift')
        earlier=Path((backup/'previous').read_text())
        r.validate(earlier)
        switch(backup,current,earlier,False)
        out('CREDITS_RESTORED',earlier.name)
        return
    check_sources(current,files)
    r.connection(current)
    out('CREDITS_PREFLIGHT',len(files),'files, migrated',schema())
    if mode=='check':return
    if not os.path.lexists(backup):
        need(not os.path.lexists(release),'missing backup')
        r.TESTS=SUITE
        r.stage(current,release,backup,commit,files,app_only=True)
    need(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid==0 and (backup/'commit').read_text()==commit,'checkpoint')
    need((backup/'previous').read_text()==str(current),'active version changed')
    r.validate(release)
    for file in files:
        need((release/file).read_bytes()==r.blob(commit,file),'staged file changed '+file)
    s.host_unchanged(backup,'')
    oldjob=r.working(worker)
    job=worker.read_text()
    need(job.count('WorkingDirectory='+str(oldjob)+'\n')==1 and oldjob.parent==r.ROOT,'unexpected worker path')
    (backup/'pay').write_text(job)
    (backup/'worker-prev').write_text(str(oldjob))
    (backup/'next-pay').write_text(job.replace('WorkingDirectory='+str(oldjob)+'\n','WorkingDirectory='+str(release)+'\n'))
    # Optional verified internal pilot mailbox. No changes to administrator privileges.
    target=(backup/'web').read_text().replace(str(current),str(release))
    if len(sys.argv)>2:
        alias=sys.argv[2]
        need(bool(re.fullmatch('[a-z0-9]{3,24}',alias)),'invalid pilot alias')
        email=alias+'@unda.pro'
        need(r.sql("SELECT count(*) FROM auth_user WHERE lower(email)='"+email+"' AND \"emailVerified\";")=='1','pilot account must be verified')
        need(target.count('[Service]')==1 and 'UNDA_VISUAL_PILOT_EMAILS=' not in target,'pilot setting exists')
        target=target.replace('[Service]','[Service]\nEnvironment=UNDA_VISUAL_PILOT_EMAILS='+email)
    (backup/'next-web').write_text(target)
    if mode=='prepare':return
    g.ready()
    migrate(release,backup)
    r.data_check(release,backup)
    data_probe(release)
    check_sources(current,files)
    s.host_unchanged(backup,'')
    need(worker.read_bytes()==(backup/'pay').read_bytes(),'worker changed')
    switch(backup,current,release,True)
    out('CREDITS_LIVE',release.name,'pilot enabled',bool(r.environment().get('UNDA_VISUAL_PILOT_EMAILS')))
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
