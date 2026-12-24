"""Closed beta deployment on unda-prod-01. bash b prepare | ship | verify | rollback.
No schema, public landing site, billing or publishing changes. A new release
must pass its own reviewer login/logout tests before the private gate is lifted.
"""
import fcntl, hashlib, importlib.util, json, os, re, resource, secrets, signal, socket, sys, time
from pathlib import Path

here=Path(__file__).resolve()
spec=importlib.util.spec_from_file_location('prior',here.with_name('n.py'))
n=importlib.util.module_from_spec(spec)
spec.loader.exec_module(n)
m,r,s,v,z,g,need,out=n.m,n.r,n.s,n.v,n.z,n.g,n.need,n.out
gate=m.load('beta-proxy.py')
test=m.load('beta-probe.py')
base=s.BASE='849e9bf919db89e623eaf8fd79534a4f5c8372da'
prev=n.PREVIOUS=m.PREVIOUS=r.ROOT/base[:12]
cfg=Path('/etc/unda/beta.env')
secret=cfg.with_name('beta-review.pass')
drop=m.DROP.with_name('95-beta.conf')
setting=b'[Service]\nEnvironmentFile=/etc/unda/beta.env\n'
app_files=set("""src/lib/auth/beta.ts
src/lib/auth/create-auth.ts
src/app/_server/auth.ts
tests/beta-auth.test.mts
src/app/(auth)/login/page.tsx
src/app/(auth)/register/page.tsx
src/app/(auth)/auth-form.tsx
src/app/beta-landing.tsx
src/app/beta-landing.module.css
tests/beta-pages.test.mts
src/app/beta/home/page.tsx
src/app/api/meta/review/route.ts
src/app/_server/meta-review.ts
src/infrastructure/web/beta-review.ts
src/infrastructure/meta/review.ts
tests/beta-review.test.mts
src/infrastructure/web/beta-session.ts
src/app/_server/beta.ts
src/app/beta/login/route.ts
src/app/beta/logout/route.ts
src/app/api/beta/member/route.ts
src/app/api/meta/callback/route.ts
tests/beta-session.test.mts""".splitlines())

def manifest(head):
    r.git('merge-base','--is-ancestor',base,head)
    helpers={'b','b.py','beta-proxy.py','beta-probe.py'}
    changed=set(r.git('diff','--no-renames','--name-only','-z',base,head).decode().split('\0'))-{''}
    need(changed-helpers-app_files <= {'docs/closed-beta.md'} and app_files <= changed,'manifest')
    for name in helpers|{'n.py','m.py','meta-proxy.py','i.py','z.py','v.py','release-study.py','release-offers.py','graphite.py','ux.py'}:
        path=here.with_name(name)
        need(path.resolve()==path and path.read_bytes()==r.blob(head,name),'deployment file drift '+name)
    for name in app_files:
        need(name not in r.HOST_OWNED and r.git('--literal-pathspecs','ls-tree',head,'--',name).startswith(b'100644 blob '),'application file')
    return sorted(app_files)

def members():
    env=r.environment()
    owner=env['META_TRIAL_OWNER_ID']
    need(re.fullmatch('[a-zA-Z0-9_.:-]{1,256}',owner),'owner ID')
    # Start with the verified pilot owner and existing internal admin(s) only.
    ids={owner}
    admins={a.strip().lower() for a in env.get('UNDA_ADMIN_EMAILS','').split(',') if a.strip()}
    for line in r.sql('SELECT json_build_array(id,email) FROM auth_user WHERE "emailVerified"').splitlines():
        uid,email=json.loads(line)
        if email.strip().lower() in admins:
            ids.add(uid)
    need(len(ids)<=25 and all(re.fullmatch('[a-zA-Z0-9_.:-]{1,256}',x) for x in ids),'member list')
    return sorted(ids)

def write_private(path,data):
    with path.open('xb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    need(path.stat().st_mode&0o777==0o600 and path.stat().st_uid==0,'protected file')

def stage_account(save,ids):
    need(not any(os.path.lexists(k) for k in (cfg,secret,drop)),'beta configuration exists')
    code=secrets.token_urlsafe(32)
    digest=hashlib.sha256(code.encode()).hexdigest()
    until=int(time.time())+400*86400
    doc='UNDA_ACCESS_MODE=closed-beta\nUNDA_BETA_MEMBER_IDS='+','.join(ids)+'\nUNDA_REVIEW_DIGEST='+digest+'\nUNDA_REVIEW_UNTIL='+str(until)+'\n'
    write_private(secret,(code+'\n').encode())
    write_private(cfg,doc.encode())
    write_private(drop,setting)
    out('BETA_ACCOUNT_READY member count',len(ids),'review account 1')

def account():
    for p in (cfg,secret,drop):
        need(p.is_file() and p.resolve()==p and p.stat().st_mode&0o777==0o600 and p.stat().st_uid==0,'account file')
    need(drop.read_bytes()==setting,'beta drop-in')
    env=r.environment()
    data=dict(x.split('=',1) for x in cfg.read_text().splitlines())
    need(all(env.get(k)==value for k,value in data.items()) and data['UNDA_ACCESS_MODE']=='closed-beta','beta enablement')
    need(env['META_TRIAL_OWNER_ID'] in data['UNDA_BETA_MEMBER_IDS'].split(','),'missing pilot')
    need(env.get('SOCIAL_PUBLISHING_ENABLED','false')=='false' and env.get('BILLING_MODE')=='flitt-sandbox'
        and env.get('UNDA_VISUAL_PILOT_EMAILS') and env.get('META_TRIAL_ENABLED')=='true','side effect settings')
    raw=secret.read_text().strip()
    need(re.fullmatch('[a-zA-Z0-9_-]{43}',raw) and hashlib.sha256(raw.encode()).hexdigest()==data['UNDA_REVIEW_DIGEST'],'review access')
    return raw

def restart(save,new,forward):
    prefix='next-' if forward else ''
    for key,path in n.UNITS.items():
        r.install((save/(prefix+key)).read_bytes(),path,path)
    r.run('systemctl','daemon-reload')
    r.run('systemctl','restart',r.WEB.name)
    for _ in range(32):
        try:
            if r.probe('/login')=='200':break
        except RuntimeError: pass
        time.sleep(1)
    else:raise RuntimeError('member login unavailable')
    r.services(new)
    need(all(r.working(worker)==new for worker in m.WORKERS.values()),'worker path')
    # The timers are intentionally paused until all service files match.
    for fn,content in z.expected(new).items():
        need(fn.read_bytes()==content,'refresh unit')
    need(r.show(z.unit.name,'Result')=='success','refresh service')
    m.dropin(True)

def reload_site(save,forward):
    path=save/('next-site' if forward else 'site')
    r.install(path.read_bytes(),r.SITE,r.SITE)
    r.run('nginx','-t')
    r.run('systemctl','reload','nginx')
    time.sleep(1)

def check(save,head,target,active):
    need(save.resolve()==save and save.stat().st_uid==0 and save.stat().st_mode&0o077==0 and
         (save/'commit').read_text()==head and (save/'previous').read_text()==str(prev),'release checkpoint')
    r.validate(prev)
    r.validate(target)
    for name in app_files:
        need((target/name).read_bytes()==r.blob(head,name),'stage drift '+name)
    for route in ['api/beta/member/route','api/meta/review/route','api/meta/callback/route','beta/home/page','beta/login/route','beta/logout/route']:
        need((target/('.next/server/app/'+route+'.js')).is_file(),'missing build '+route)
    old=(save/'site').read_text()
    need(old==(prev/r.CONF).read_text(),'rollback Nginx source')
    new=gate.candidate(old,m.i.clean)
    need(new==(save/'next-site').read_text()==(target/r.CONF).read_text(),'Nginx candidate')
    need(r.SITE.read_text()==(new if active else old),'ingress drift')
    for key,path in n.UNITS.items():
        before=(save/key).read_bytes()
        after=(save/('next-'+key)).read_bytes()
        need(before.replace(str(prev).encode(),str(target).encode())==after,'unit transformation '+key)
        need(not path.is_symlink() and path.read_bytes()==(after if active else before),'unit drift '+key)
    need(r.admin_setting()==(save/'previous-admin').read_bytes(),'admin service configuration')
    m.dropin(True)
    r.services(target if active else prev)

def restore(save):
    # Restore and actually probe the network gate first. Never run a previous
    # unrestricted authentication build under the public-facing beta vhost.
    reload_site(save,False)
    need(r.probe('/login','http_code','--interface','127.0.0.2')=='503','private gate recovery')
    if drop.exists():
        need(drop.read_bytes()==setting,'beta override drift')
        drop.unlink()
    restart(save,prev,False)
    for fn in (cfg,secret):
        if fn.is_file():
            fn.rename(save/fn.name)
    out('BETA_RESTORED',prev.name)

def ship(save,head,target,rollback):
    check(save,head,target,rollback)
    g.ready()
    if not rollback:
        ids=members()
        need(not any(os.path.lexists(k) for k in (cfg,secret,drop)),'existing beta')
        n.backup(save)
        r.data_check(target,save)
        m.environment(head,True)
        v.check_sources(prev,sorted(app_files))
    mask=signal.pthread_sigmask(signal.SIG_BLOCK,[signal.SIGHUP,signal.SIGINT,signal.SIGTERM])
    try:
        m.pause()
        g.ready()
        check(save,head,target,rollback)
        if rollback:
            restore(save)
            return
        try:
            stage_account(save,ids)
            restart(save,target,True)
            need(r.probe('/login','http_code','--interface','127.0.0.2')=='503','old protection')
            test.probes(r.run,need,out,account(),direct=True)
            reload_site(save,True)
            test.probes(r.run,need,out,account())
            check(save,head,target,True)
        except BaseException:
            out('BETA_RECOVERING')
            restore(save)
            raise
    finally:
        try:m.resume()
        finally:signal.pthread_sigmask(signal.SIG_SETMASK,mask)
    z.enabled(target)
    need(r.show(v.timer,'ActiveState')=='active','payments timer')
    out('BETA_LIVE',target.name)

def main(mode):
    need(mode in ('prepare','check','ship','verify','rollback'),'action')
    head=r.git('rev-parse','--verify','HEAD').decode().strip()
    files=manifest(head)
    # Reuse the already built, byte-checked release if only the deploy tooling changed.
    built='b4d914b74210ccc72bc53dd9a9b03f8fd67cfea3'
    delta=set(r.git('diff','--name-only','--no-renames',built,head).decode().splitlines())
    if delta <= {'b.py','beta-probe.py','docs/closed-beta.md'}:
        head=built
    current=r.working(r.WEB)
    target=r.ROOT/head[:12]
    save=r.BACKUPS/('unda-beta-'+target.name)
    out('BETA',current.name,'->',target.name)
    if current==target:
        if mode=='rollback':
            return ship(save,head,target,True)
        check(save,head,target,True)
        z.enabled(target)
        need(r.show(v.timer,'ActiveState')=='active','payments timer')
        test.probes(r.run,need,out,account())
        out('BETA_VERIFIED',target.name)
        return
    need(current==prev and mode not in ('rollback','verify'),'unexpected service release')
    r.services(prev)
    m.dropin(True)
    m.environment(head,True)
    z.enabled(prev)
    need(m.migrated() and r.SITE.read_bytes()==(prev/r.CONF).read_bytes(),'server drift')
    need(all(r.working(worker)==prev for worker in m.WORKERS.values()),'service mismatch')
    m.secure_dir(cfg.parent)
    m.secure_dir(drop.parent)
    ver=json.loads((prev/'node_modules/better-auth/package.json').read_text())['version']
    out('AUTH_VERSION',ver,'INVITED',len(members()))
    v.check_sources(prev,files)
    need(b'--with-http_auth_request_module' in r.run('nginx','-V',err=r.subprocess.STDOUT),'nginx auth_request module')
    new=gate.candidate(r.SITE.read_text(),m.i.clean)
    if mode=='ship' and not drop.exists() and cfg.exists() and secret.exists() and not r.environment().get('UNDA_ACCESS_MODE'):
        # An interrupted rollback left an inactive generated credential. Keep it in
        # the protected original checkpoint and generate a fresh, unrelated one.
        prior=r.BACKUPS/('unda-beta-'+built[:12])
        need((prior/'commit').read_text()==built and prior.stat().st_uid==0 and not prior.stat().st_mode&0o077,'previous beta release')
        need((prior/'site').read_bytes()==r.SITE.read_bytes(),'old gate must be active')
        for p in (cfg,secret):
            need(p.resolve()==p and p.stat().st_uid==0 and p.stat().st_mode&0o777==0o600,'beta credentials')
        data=dict(line.split('=',1) for line in cfg.read_text().splitlines())
        need(data['UNDA_ACCESS_MODE']=='closed-beta' and data['UNDA_REVIEW_DIGEST']==hashlib.sha256(secret.read_text().strip().encode()).hexdigest(),'inactive login')
        for p in (cfg,secret):
            dest=prior/('inactive-'+p.name)
            need(not dest.exists(),'archive exists')
            p.rename(dest)
        out('BETA_UNUSED_CREDENTIAL_ARCHIVED')
    need(not any(os.path.lexists(p) for p in (cfg,secret,drop)),'unexpected beta settings')
    if mode=='check':
        out('BETA_PREFLIGHT_OK')
        return
    if not save.exists():
        need(not os.path.lexists(target),'missing release checkpoint')
        r.TESTS=sorted(name for name in files if name.startswith('tests/'))+m.TESTS
        r.proxy=lambda site:gate.candidate(site,m.i.clean)
        r.stage(prev,target,save,head,files)
        m.snapshot_workers(save,target)
    check(save,head,target,False)
    need((save/'next-site').read_text()==new,'candidate verification')
    out('BETA_PREPARED',target.name)
    if mode=='ship':
        return ship(save,head,target,False)

if __name__=='__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        need(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu'
            and socket.gethostname().split('.')[0]=='unda-prod-01','server only')
        need(len(sys.argv) in (1,2),'arguments')
        with open('/run/lock/unda-public.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            main(sys.argv[1] if len(sys.argv)==2 else 'check')
    except Exception as e:
        out('BETA_STOP',str(e)[:175] if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
