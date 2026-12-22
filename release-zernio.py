"""Deploy the reviewed Zernio changes on top of the active UNDA app.
Run with sudo python3 release-zernio.py <commit prefix> [check|prepare|switch|deploy|verify|hook|rollback].
Preserve host overlays, current app access rules, mail, accounting and the public site.
No post creation, OAuth grants, subscriber edits or generic worker startup.
"""
from pathlib import Path
import base64, fcntl, getpass, hashlib, hmac, json, os, pwd, re, secrets
import resource, shutil, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request, warnings

BASE = '392858391121aafde1a227d692bafc6116394f84'
V2 = '3fae1dc9cc78ef73e14ff5f75edfcb68c29a17a9'
MIGRATION = '0035_zernio_v2_linkedin.sql'
ORIGIN = 'https://app.unda.pro'
ENDPOINT = ORIGIN + '/api/webhooks/zernio'
ROOT = Path('/srv/unda/releases')
UNIT = Path('/etc/systemd/system/unda-accounts.service')
JOB = UNIT.with_name('unda-strategy.service')
SITE = Path('/etc/nginx/sites-enabled/unda-sandbox')
ENV = Path('/etc/unda-accounts.env')
LIVE = {'unit':UNIT, 'job':JOB, 'site':SITE, 'env':ENV}
REPO = Path(__file__).resolve().parent
phase = 'start'
def step(stage):
    global phase
    phase = stage
    print('Z2', stage, flush=True)

def require(ok, label):
    if not ok:
        raise RuntimeError(label)

def run(*args, data=None, cwd='/', timeout=60, out=subprocess.PIPE, err=subprocess.PIPE):
    p = subprocess.run(args, input=data, cwd=cwd, stdout=out, stderr=err, timeout=timeout)
    if p.returncode:
        raise RuntimeError('failed ' + str(args[0]) + ' rc=' + str(p.returncode))
    return p.stdout

def git(*args):
    return run('sudo','-Hu','ubuntu','git','-C',REPO,*args)

def app(*args, **kw):
    return run('sudo','-Hu','unda','env','-i','USER=unda','LOGNAME=unda','LANG=C.UTF-8',
               'HOME='+pwd.getpwnam('unda').pw_dir,'PATH='+os.environ['PATH'],'NEXT_TELEMETRY_DISABLED=1',*args,**kw)

def sql(statement):
    return app('psql','-XqAt','-v','ON_ERROR_STOP=1','-d','unda',data=statement.encode()).decode().strip()

def working(unit):
    return Path(run('systemctl','show','-p','WorkingDirectory','--value',unit.name).decode().strip())

def validate(directory):
    require(directory.parent==ROOT and re.fullmatch('[a-f0-9]{12}',directory.name)
            and directory.is_dir() and not directory.is_symlink() and (directory/'.next/BUILD_ID').is_file(), 'release path')

def healthy(directory):
    validate(directory)
    require(working(UNIT)==directory==working(JOB), 'service paths')
    for svc in [UNIT.name, 'unda-strategy.timer', 'unda-bank-v2.socket']:
        run('systemctl','is-active','--quiet',svc)
    require(run('systemctl','show','-p','ActiveState','--value',JOB.name).strip()==b'inactive','strategy currently running')
    for path in LIVE.values():
        require(path.is_file() and not path.is_symlink(), 'unexpected service setup')

def settings():
    pid = int(run('systemctl','show','-p','MainPID','--value',UNIT.name))
    require(pid>1,'app stopped')
    env = {}
    for item in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0'):
        k,_,v = item.partition(b'=')
        if k.startswith((b'ZERNIO_',b'SOCIAL_')) or k==b'BETTER_AUTH_URL':
            env[k.decode()] = v.decode()
    require(ENV.stat().st_uid==0 and ENV.stat().st_mode & 0o077 == 0,'env permissions')
    require(env.get('BETTER_AUTH_URL','').rstrip('/')==ORIGIN, 'unexpected app origin')
    require(env.get('SOCIAL_PUBLISHING_ENABLED','false')=='false', 'publication must be paused')
    require(env.get('ZERNIO_API_KEY') and env.get('SOCIAL_CONNECTION_CONTEXT_KEY'), 'app connection keys missing')
    return env

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None

def remote(key, route, body=None):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    headers = {'Authorization':'Bearer '+key,'Accept':'application/json','User-Agent':'UNDA-v2/1.0'}
    if body is not None:
        headers['Content-Type']='application/json'
    req=urllib.request.Request('https://api.zernio.com/v2/'+route,headers=headers,
        data=None if body is None else json.dumps(body).encode())
    try:
        with opener.open(req,timeout=12) as res:
            return json.loads(res.read(2000000))
    except urllib.error.HTTPError as exc:
        raise RuntimeError('v2 '+route.split('?')[0].split('/')[0]+' HTTP '+str(exc.code)) from None

def inspect_api(env):
    key=env['ZERNIO_API_KEY']
    data=remote(key,'auth/verify')
    require(data['key']['permission']=='read-write' and not data['access']['readOnly'],'provider write permission missing')
    profiles=remote(key,'profiles?limit=1')
    require(isinstance(profiles['data'],list),'profile list')
    print('V2 profiles OK',flush=True)
    if env.get('ZERNIO_ANALYTICS_KEY'):
        try:
            ana=remote(env['ZERNIO_ANALYTICS_KEY'],'auth/verify')
            require(ana['workspace']['id']==data['workspace']['id'],'analytics workspace')
            print('V2 analytics verified',flush=True)
        except RuntimeError as e:
            print('ANALYTICS_CHECK',str(e),flush=True)
    return inspect_hooks(env)

def inspect_hooks(env):
    key=env['ZERNIO_API_KEY']
    try:
        hooks=remote(key,'webhooks?limit=100')
    except RuntimeError as exc:
        if str(exc)!='v2 webhooks HTTP 403': raise
        print('WEBHOOK_PERMISSION_REQUIRED',flush=True)
        return None
    require(hooks['pagination']['hasMore'] is False,'more webhook pages')
    matching=[x for x in hooks['data'] if x['url']==ENDPOINT and x['isActive']]
    current=[x for x in matching if x['payloadVersion']==2]
    print('HOOKS v1',len(matching)-len(current),'v2',len(current),flush=True)
    require(len(current)<=1,'duplicate active hooks')
    if current:
        ident=current[0]['id']
        require(re.fullmatch('[A-Za-z0-9_-]+',ident),'invalid hook id')
        require(current[0]['hasSecret'] and not any(current[0].get(x) for x in ['accountIds','profileIds']),'hook scope')
        require(current[0].get('name')=='UNDA Social v2' or env.get('ZERNIO_WEBHOOK_SECRET'),'unrecognized webhook')
        cred=remote(key,'webhooks/'+ident+'/credentials')
        require(cred.get('secret') and (not env.get('ZERNIO_WEBHOOK_SECRET') or cred['secret']==env['ZERNIO_WEBHOOK_SECRET']),'existing hook secret mismatch')
        env['ZERNIO_WEBHOOK_SECRET']=cred['secret']
        return ident
    return None

def site_config(current,reference):
    before='api/social/connections/(?:facebook|instagram|facebook/pages|facebook/select-page|disconnect|zernio/callback)'
    after='api/social/connections/(?:facebook|instagram|linkedin|pages|select-page|callback|facebook/pages|facebook/select-page|disconnect|zernio/callback)'
    require(current.count(before)==1 and '/api/webhooks/zernio' not in current,'proxy allowlist needs review')
    current=current.replace(before, ('' if 'api/social/schedules' in current else 'api/social/schedules|')+after)
    block='    location = /api/webhooks/zernio {'
    end='    location ^~ /assets/ {'
    require(reference.count(block)==1 and current.count(end)==1,'proxy anchor')
    return current.replace(end,reference[reference.index(block):reference.index(end)]+end)

def env_config(source,env):
    secret=env.get('ZERNIO_WEBHOOK_SECRET') or ('whsec_'+base64.b64encode(secrets.token_bytes(32)).decode())
    require(re.fullmatch(r'[a-zA-Z0-9_+/.=-]{24,256}',secret),'signing key format')
    for key,value in [('ZERNIO_API_BASE_URL','https://api.zernio.com/v2'),('ZERNIO_WEBHOOK_SECRET',secret)]:
        pat=r'(?m)^[ \t]*'+key+r'=.*$'
        require(len(re.findall(pat,source))<=1,'duplicate setting')
        source=re.sub(pat,key+'='+value,source) if re.search(pat,source) else source.rstrip('\n')+'\n'+key+'='+value+'\n'
    return source

def install(source,dest):
    st=dest.stat()
    fd,name=tempfile.mkstemp(prefix='.z2.',dir=dest.parent)
    try:
        with os.fdopen(fd,'wb') as dst:
            dst.write(source.read_bytes())
            os.fchown(dst.fileno(),st.st_uid,st.st_gid)
            os.fchmod(dst.fileno(),st.st_mode & 0o777)
            dst.flush()
            os.fsync(dst.fileno())
        os.replace(name,dest)
    finally:
        Path(name).unlink(missing_ok=True)

def probe(path,method='GET',payload=None,headers=None):
    req=['curl','--noproxy','*','--resolve','app.unda.pro:443:127.0.0.1',
         '--max-time','8','-s','-o','/dev/null','-w','%{http_code}','-X',method,
         '-H','Origin: '+ORIGIN,'-H','Content-Type: application/json']
    if payload is not None: req+=['--data-binary','@-']
    for name,val in (headers or {}).items(): req+=['-H',name+': '+val]
    return int(run(*req,ORIGIN+path,data=payload))

def ready():
    for i in range(25):
        try:
            if probe('/login')==200: return
        except RuntimeError:
            pass
        time.sleep(1)
    raise RuntimeError('login did not return 200')

def smoke(env):
    for path,method,code in [
        ('/register','GET',200),('/cabinet','GET',307),
        ('/api/social/connections/linkedin','POST',401),
        ('/api/social/connections/pages','GET',401),
        ('/api/social/connections/select-page','POST',401),
        ('/api/social/connections/callback','GET',303),
        ('/api/webhooks/zernio','POST',401)]:
        actual=probe(path,method,b'{}' if method=='POST' else None)
        print(path,actual,flush=True)
        require(actual==code or (path=='/cabinet' and actual==303),'route check '+path)
    kid='test_'+secrets.token_hex(10)
    ts=str(int(time.time()))
    data=json.dumps(dict(id=kid,apiVersion=2,test=True,type='post.published',data={'object':{}})).encode()
    secret=env['ZERNIO_WEBHOOK_SECRET']
    raw=base64.b64decode(secret[6:]) if secret.startswith('whsec_') else secret.encode()
    signature=hmac.new(raw,(kid+'.'+ts+'.').encode()+data,hashlib.sha256).digest()
    headers={'webhook-id':kid,'webhook-timestamp':ts,'webhook-signature':'v1,'+base64.b64encode(signature).decode()}
    require(probe('/api/webhooks/zernio','POST',data,headers)==204,'signed loopback')
    require(probe('/api/webhooks/zernio','POST',data+b' ',headers)==400,'tampered signature')
    print('SIGNED_OK 204 TAMPERED_REJECTED 400',flush=True)

def register(release,env):
    step('subscription')
    # Drop privileges before calling the reviewed setup utility. No secret in argv, files or output.
    owner=pwd.getpwnam('unda')
    child={k:env[k] for k in ['ZERNIO_API_KEY','ZERNIO_WEBHOOK_SECRET','BETTER_AUTH_URL','SOCIAL_ANALYTICS_ENABLED'] if k in env}
    child.update(PATH=os.environ['PATH'],HOME=owner.pw_dir,NODE_ENV='production')
    def check(*extra):
        r=subprocess.run(['node','--import','tsx','scripts/zernio-webhook.mts',*extra],cwd=release,env=child,
             user=owner.pw_uid,group=owner.pw_gid,extra_groups=[],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=60)
        return r.returncode
    status=check()
    if status==2:
        require(check('--register')==0,'registration not confirmed')
        status=check()
    require(status==0,'subscription verification')
    ident=inspect_hooks(env)
    require(ident,'missing v2 subscription')
    step('provider-test')
    test=remote(env['ZERNIO_API_KEY'],'webhooks/'+ident+'/tests',{'event':'post.published'})
    # WebhookTest reports null statusCode on success. The delivery log holds the
    # actual response code. The separate signed loopback test requires HTTP 204.
    require(test.get('webhookId')==ident and test.get('event')=='post.published'
            and test.get('delivered') is True and test.get('errorMessage','missing') is None
            and test.get('statusCode','missing') in (None,204),'provider test delivery')
    print('ZERNIO_TEST delivered',flush=True)

def stage(previous,release,backup,env):
    step('stage')
    for name,src in LIVE.items():
        shutil.copy2(src,backup/name)
    (backup/'previous').write_text(str(previous))
    for name in ['unit','job']:
        old=(backup/name).read_text()
        require('WorkingDirectory='+str(previous) in old,'unit differs')
        (backup/('next-'+name)).write_text(old.replace(str(previous),str(release)))
    source=(backup/'env').read_text()
    (backup/'next-env').write_text(env_config(source,env))
    expected=git('show',V2+':scripts/auth/accounts.conf').decode()
    proxy=site_config((backup/'site').read_text(),expected)
    (backup/'next-site').write_text(proxy)
    sites=backup/'sites'
    sites.mkdir()
    for host in SITE.parent.iterdir():
        if host==SITE: shutil.copyfile(backup/'next-site',sites/host.name)
        else: (sites/host.name).symlink_to(host)
    config=Path('/etc/nginx/nginx.conf').read_text()
    require(config.count('/etc/nginx/sites-enabled/*;')==1,'nginx include')
    (backup/'nginx.conf').write_text(config.replace('/etc/nginx/sites-enabled/*;',str(sites)+'/*;'))
    run('nginx','-t','-c',backup/'nginx.conf')
    step('merge')
    tmp=Path(tempfile.mkdtemp(prefix='build.',dir=ROOT))
    require(not run('find',previous,'(','-name','node_modules','-o','-name','.next',')',
                    '-prune','-o','!','-type','f','!','-type','d','-print','-quit'),'release contains links')
    require((previous/'node_modules').is_dir() and not (previous/'node_modules').is_symlink(),'dependencies')
    shutil.copytree(previous,tmp,dirs_exist_ok=True,ignore=shutil.ignore_patterns(
        'node_modules','.next','next-env.d.ts','tsconfig.tsbuildinfo','.env*','.git'))
    patch=git('diff','--no-ext-diff','--no-textconv','--binary','--no-renames',BASE,V2,'--',
              'src','tests','db/migrations/'+MIGRATION,'scripts/public/policies.mjs','scripts/zernio-webhook.mts','scripts/check-overview.mts')
    (backup/'source.patch').write_bytes(patch)
    for flag in [['--check'],[]]:
        with (backup/'patch.log').open('wb') as log:
            run('git','-C',tmp,'apply',*flag,backup/'source.patch',err=log)
    # Next checks the .mts tests in production builds. Match the adapter and all fixtures.
    (tmp/'tests/zernio-setup.test.mts').write_bytes(git('show','HEAD:tests/zernio-setup.test.mts'))
    (tmp/'scripts/zernio-webhook.mts').write_bytes(git('show','HEAD:scripts/zernio-webhook.mts'))
    (tmp/'scripts/auth/accounts.conf').write_text(proxy)
    require((tmp/'db/migrations'/MIGRATION).read_bytes()==git('show',V2+':db/migrations/'+MIGRATION),'migration differs')
    require((tmp/'package-lock.json').read_bytes()==(previous/'package-lock.json').read_bytes(),'dependencies differ')
    run('cp','-a','--reflink=auto',previous/'node_modules',tmp/'node_modules',timeout=180)
    step('build')
    run('chown','-R','unda:unda',tmp)
    try:
        with (backup/'build.log').open('wb') as log:
            app('npm','run','build',cwd=tmp,err=subprocess.STDOUT,out=log,timeout=480)
    except RuntimeError:
        errors=[line for line in (backup/'build.log').read_text(errors='replace').splitlines()
                if re.match(r'^(?:src|tests|scripts)/[a-zA-Z0-9_./()-]+.*error TS[0-9]+:',line)]
        for line in errors[:5]: print(line[:185],flush=True)
        raise
    require((tmp/'.next/BUILD_ID').is_file(),'no build')
    (tmp/'.next/cache').mkdir(exist_ok=True)
    run('chown','-R','root:unda',tmp)
    run('chmod','-R','g+rX,go-w',tmp)
    run('chown','-R','unda:unda',tmp/'.next/cache')
    tmp.rename(release)
    validate(release)

def overview(release,env):
    if not env.get('ZERNIO_ANALYTICS_KEY'): return
    step('read-only metrics')
    owner=pwd.getpwnam('unda')
    child=dict(PATH=os.environ['PATH'],HOME=owner.pw_dir,NODE_ENV='production',BETTER_AUTH_URL=ORIGIN,
               ZERNIO_ANALYTICS_KEY=env['ZERNIO_ANALYTICS_KEY'])
    pid=int(run('systemctl','show','-p','MainPID','--value',UNIT.name))
    for item in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0'):
        if item.startswith(b'DATABASE_URL='): child['DATABASE_URL']=item.partition(b'=')[2].decode()
    if not child.get('DATABASE_URL'): return
    try:
        result=subprocess.run(['node','--import','tsx','scripts/check-overview.mts'],cwd=release,env=child,
            user=owner.pw_uid,group=owner.pw_gid,extra_groups=[],capture_output=True,timeout=90)
        if result.returncode:
            print('OVERVIEW_REVIEW',flush=True)
        else:
            print('OVERVIEW_OK', 'live_metrics' if b'UNDA_METRICS_OK' in result.stdout else 'no_eligible_connection',flush=True)
    except subprocess.TimeoutExpired:
        print('OVERVIEW_TIMEOUT',flush=True)

def checkpoint(previous,release,backup):
    step('backup')
    healthy(previous)
    for name,src in LIVE.items():
        require((backup/name).read_bytes()==src.read_bytes(),'configuration changed')
    dump=backup/'unda.dump'
    with dump.open('xb') as fp:
        app('pg_dump','-Fc','-d','unda',timeout=240,out=fp)
    toc=run('pg_restore','-l',dump)
    require(b'TABLE DATA public schema_migrations' in toc and b'TABLE DATA public social_connection_intents' in toc,'database backup')
    run('pg_restore','-f','/dev/null',dump,timeout=240)
    print('VERIFIED_DB_BACKUP',dump.stat().st_size,flush=True)
    step('migration')
    migration=(release/'db/migrations'/MIGRATION).read_text()
    sql("BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='45s';\n"+migration+
        "\nINSERT INTO schema_migrations(name) VALUES ('"+MIGRATION+"'); COMMIT;")
    require(sql("SELECT count(*) FROM schema_migrations WHERE name='"+MIGRATION+"';")=='1','migration ledger')

def activate(backup,prefix):
    for name,path in LIVE.items():
        install(backup/(prefix+name),path)
    run('nginx','-t')
    run('systemctl','daemon-reload')
    run('systemctl','restart',UNIT.name)
    ready()
    run('systemctl','reload','nginx')
    time.sleep(2)

def restore(backup,previous):
    step('restore')
    activate(backup,'')
    healthy(previous)
    print('Z2_RESTORED',previous.name,flush=True)

def main():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0,0))
    os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
    require(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu' and socket.gethostname().split('.')[0]=='unda-prod-01','host')
    require(len(sys.argv) in [2,3] and re.fullmatch('[0-9a-f]{12,40}',sys.argv[1]),'reviewed commit required')
    mode=sys.argv[2] if len(sys.argv)==3 else 'check'
    require(mode in ['check','prepare','switch','deploy','rollback','verify','hook'],'mode')
    with open('/run/lock/unda-public.lock','a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        commit=git('rev-parse','--verify','HEAD').decode().strip()
        require(commit.startswith(sys.argv[1]) and git('show',commit+':release-zernio.py')==Path(__file__).read_bytes(),'checkout differs')
        git('merge-base','--is-ancestor',V2,commit)
        release=ROOT/commit[:12]
        backup=Path('/var/backups')/('unda-z2-'+commit[:12])
        active=working(UNIT)
        print('ACTIVE',active,flush=True)
        healthy(active)
        run('nginx','-t')
        if mode in ['verify','hook','rollback']:
            require(active==release and not backup.is_symlink() and backup.stat().st_uid==0 and
                    (backup/'commit').read_text()==commit,'checkpoint')
            if mode=='rollback':
                for name,src in LIVE.items():
                    require((backup/('next-'+name)).read_bytes()==src.read_bytes(),'configuration drift')
                previous=Path((backup/'previous').read_text())
                validate(previous)
                restore(backup,previous)
                return
        if mode in ['check','deploy','prepare']:
            step('preflight')
            require(not backup.exists() and not release.exists(),'release exists')
            ledger=sql('SELECT name FROM schema_migrations;').splitlines()
            require('0034_study_metrics.sql' in ledger and MIGRATION not in ledger,'migration history differs')
            require(sql("SELECT count(*) FROM social_provider_publish_requests WHERE state='dispatchStarted';")=='0','in-flight attempts')
            print('ACTIVE_BINDINGS',sql("SELECT count(*) FROM social_provider_account_bindings WHERE provider='zernio' AND connection_status='connected' AND binding_status='active';"),flush=True)
            env=settings()
            step('provider')
            inspect_api(env)
            if mode=='check':
                print('Z2_CHECK_OK')
                return
            backup.mkdir(mode=0o700)
            (backup/'commit').write_text(commit)
            print('CHECKPOINT',backup,flush=True)
            stage(active,release,backup,env)
            overview(release,env)
            if mode=='prepare':
                print('Z2_PREPARED',release.name,flush=True)
                return
        if mode=='switch':
            require(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid==0 and
                    (backup/'commit').read_text()==commit and (backup/'previous').read_text()==str(active)
                    and not (backup/'unda.dump').exists(),'switch checkpoint')
            validate(release)
            require(not run('find',release,'-path',release/'.next/cache','-prune','-o','!',
                    '-user','root','-print','-quit'),'release ownership')
            inspect_api(settings())
        if mode in ['switch','deploy']:
            checkpoint(active,release,backup)
            try:
                step('switch')
                activate(backup,'next-')
                healthy(release)
                step('smoke')
                smoke(settings())
            except BaseException:
                restore(backup,active)
                raise
        else:
            smoke(settings())
        print('Z2_APP_LIVE',release.name,flush=True)
        env=settings()
        if mode=='hook':
            # Prompt only at the local console, with echo off. No shell arguments or persistent credential.
            require(sys.stdin.isatty(),'local console required')
            warnings.simplefilter('error', getpass.GetPassWarning)
            owner=remote(env['ZERNIO_API_KEY'],'auth/verify')['workspace']['id']
            key=getpass.getpass('Temporary webhook key (hidden): ')
            require(re.fullmatch(r'[a-zA-Z0-9_.-]{20,300}',key),'key format')
            metadata=remote(key,'auth/verify')
            require(metadata['workspace']['id']==owner and metadata['key']['permission']=='read-write'
                    and metadata['key']['scope']=='full','wrong workspace or permission')
            require(not {'publishing','accounts','webhooks'}.intersection(metadata['access']['disabledResourceGroups']),'missing event groups')
            env['ZERNIO_API_KEY']=key
        elif mode!='verify':
            try:
                remote(env['ZERNIO_API_KEY'],'webhooks?limit=1')
            except RuntimeError as exc:
                if str(exc)!='v2 webhooks HTTP 403': raise
                print('Z2_APP_VERIFIED publishing=off webhook=requires_setup_key',flush=True)
                return
        register(release,env)
        print('Z2_VERIFIED publishing=off',flush=True)

if __name__=='__main__':
    try:
        main()
    except Exception as error:
        detail=str(error)[:110] if type(error)==RuntimeError else type(error).__name__
        tb=error.__traceback__
        while tb.tb_next: tb=tb.tb_next
        print('Z2_STOP',phase,detail,'line',tb.tb_lineno,flush=True)
        sys.exit(1)
