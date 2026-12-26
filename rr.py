"""Reel director pilot, one isolated worker. No proxy changes or publishing.
bash rr prepare|ship|verify|rollback. Each pilot step requires separate approval.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import socket
import sys
import time

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('story_release', here.with_name('st.py'))
st = importlib.util.module_from_spec(spec)
spec.loader.exec_module(st)
y, x, h, p, b, m, r, need = st.y, st.x, st.h, st.p, st.b, st.m, st.r, st.need
BASE = '1adf1d12e6b1fc7592a61e05071d66db76495f22'
MIG = '0050_reel_director.sql'
UNIT = Path('/etc/systemd/system/unda-reels.service')
OPENAI = Path('/etc/unda-social/openai.env')
GEMINI = Path('/etc/unda/omni.env')
TESTS = [*p.TESTS, *('tests/'+name+'.test.mts' for name in (
    'creative-team','omni-provider','omni-observe','reel-direction','reel-video'))]
FILES = set("""db/migrations/0050_reel_director.sql
scripts/reel-cups.mts
scripts/reel-worker.mts
src/app/admin/views.tsx
src/app/cabinet/brand/reels.ts
src/app/cabinet/brand/route.ts
src/app/cabinet/page.tsx
src/app/cabinet/reel-director.tsx
src/app/cabinet/reel.css
src/application/admin-console/model.ts
src/application/admin-console/prices.ts
src/application/weekly-planning/idea-bank.ts
src/application/weekly-planning/posts.ts
src/application/weekly-planning/team-check.ts
src/application/weekly-planning/team.ts
src/blueprints/social/creative/model.ts
src/blueprints/social/creative/team.ts
src/blueprints/social/ideas/preparation.ts
src/blueprints/social/ideas/review.ts
src/blueprints/social/reels/index.ts
src/blueprints/social/reels/voices.ts
src/blueprints/social/weekly-planning/cadence.ts
src/blueprints/social/weekly-planning/post-editorial.ts
src/blueprints/social/weekly-planning/posts.ts
src/blueprints/social/weekly-planning/prompts/posts.ts
src/infrastructure/models/runtime-policy.ts
src/infrastructure/omni/index.ts
src/infrastructure/omni/meter.ts
src/infrastructure/omni/mp4.ts
src/infrastructure/omni/observe.ts
src/infrastructure/omni/transport.ts
src/infrastructure/postgres/admin-console-store.ts
src/infrastructure/postgres/reel-store.ts
src/infrastructure/postgres/social-publication-store.ts
src/infrastructure/postgres/weekly-planning-store.ts
src/infrastructure/postgres/weekly-posts-store.ts
src/infrastructure/web/reel-video.ts
src/worker/reels.ts
src/worker/weekly-posts.ts
tests/creative-team.test.mts
tests/facebook-flow.test.mts
tests/facebook-provider.test.mts
tests/facebook-view.test.mts
tests/omni-fixtures.mts
tests/omni-observe.test.mts
tests/omni-provider.test.mts
tests/reel-direction.test.mts
tests/reel-ui.test.mts
tests/reel-video.test.mts
tests/reels.integration.test.mts
tests/team-posts.test.mts""".splitlines())
TOOLS = {'rr', 'rr.py'}
def out(*args):
    p.out('REELS', *args)

def manifest(head):
    r.git('merge-base','--is-ancestor',BASE,head)
    diff = set(r.git('diff','--no-renames','--name-only','-z',BASE,head).decode().split('\0'))-{''}
    extra = {n for n in diff if n.startswith('docs/') or n in {
        '.env.example','package.json','tsconfig.domain-build.json','tests/omni-preview.test.mts'}}
    need(diff-extra == (FILES-set(p.TESTS)) | TOOLS,'manifest')
    for n in FILES | TOOLS | st.TOOLS | y.TOOLS | p.DEPLOY | p.HELPERS:
        f=here.parent / n
        need(f.is_file() and f.resolve()==f and f.read_bytes()==r.blob(head,n),'source drift '+n)
    for name in FILES:
        need(name not in r.HOST_OWNED and '..' not in Path(name).parts
             and name.startswith(('src/','tests/','scripts/reel-','db/migrations/0050'))
             and r.git('--literal-pathspecs','ls-tree',head,'--',name).startswith(b'100644 blob '),'mode '+name)

def migrated():
    need(st.migrated(), 'Story schema')
    names=r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0050%';").splitlines()
    need(names in ([],[MIG]),'conflicting migration')
    count=r.sql("""SELECT count(*) FROM pg_tables WHERE schemaname='public'
        AND tablename IN ('reel_profiles','reel_jobs','reel_movies','reel_worker');""")
    need(count==('4' if names else '0'),'partial migration')
    return bool(names)

def service(target):
    owner=r.environment()['META_TRIAL_OWNER_ID']
    need(re.fullmatch('[a-zA-Z0-9_-]{1,140}',owner),'pilot identity')
    return f"""[Unit]
Description=UNDA private Reel director
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=unda
Group=unda
WorkingDirectory={target}
EnvironmentFile={OPENAI}
EnvironmentFile={GEMINI}
Environment=NODE_ENV=production PGUSER=unda BILLING_MODE=flitt-sandbox UNDA_REEL_OWNER_ID={owner}
Environment=DATABASE_URL=postgresql:///unda?host=/var/run/postgresql
ExecStartPre=/usr/local/bin/node --import tsx scripts/reel-worker.mts --check
ExecStart=/usr/local/bin/node --import tsx scripts/reel-worker.mts
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
UMask=0077
LimitCORE=0
Restart=on-failure
RestartSec=30
TimeoutStopSec=930

[Install]
WantedBy=multi-user.target
""".encode()

def safe_env():
    for path in (OPENAI,GEMINI):
        need(path.resolve()==path and path.is_file() and path.stat().st_uid==0 and
             not path.stat().st_mode & 0o027, 'check service settings '+path.name)
    need(r.environment().get('OPENAI_API_KEY') and Path('/usr/local/bin/node').is_file(),'model configuration')
    need(not r.environment().get('GEMINI_API_KEY'),'unexpected web key')

def alive():
    return r.show(UNIT.name,'ActiveState')=='active' and r.sql("""SELECT count(*) FROM reel_worker r
      JOIN facebook_spaces s ON s.owner_id=r.owner_id JOIN facebook_posts p ON p.space=s.space
      WHERE p.id='52ca64c7-4b50-42bd-bfe5-b7bf9524c36f' AND r.last_seen>now()-interval '65 seconds';""")=='1'

def remove(target):
    need(UNIT.is_file() and UNIT.read_bytes()==service(target),'unknown unit')
    r.run('systemctl','disable','--now',UNIT.name,timeout=965)
    UNIT.unlink()
    r.run('systemctl','daemon-reload')

def pilot(target,mode):
    proc=r.node(target,'--import','tsx','scripts/reel-cups.mts',mode)
    for line in proc.stdout.decode().splitlines():
        if line.startswith(('CUPS','reel_','METER','SPEECH','NOTE')):
            print(line[:1400],flush=True)
    need(proc.returncode==0,'cup check')

def main(mode):
    mode={'p':'prepare','s':'ship','v':'verify','c':'cups','m':'movie','i':'inspect','r':'result'}.get(mode,mode)
    need(mode in ('check','prepare','ship','verify','rollback','cups','movie','result','inspect'),'mode')
    head=r.git('rev-parse','--verify','HEAD').decode().strip()
    target=r.ROOT/head[:12]
    save=r.BACKUPS/('unda-reels-'+target.name)
    active=r.working(r.WEB)
    out('ACTIVE',active.name,'TARGET',target.name)
    if os.path.lexists(save):
        need(save.is_dir() and save.resolve()==save and save.stat().st_uid==0 and not save.stat().st_mode & 0o077,'checkpoint')
        old=Path((save/'previous').read_text())
    else:
        old=active
    r.validate(old)
    need(active in (old,target) and target!=old,'active release changed')
    if mode in ('result','cups','movie','inspect'):
        need(active==target and UNIT.read_bytes()==service(target) and (mode=='result' or alive()),'worker offline')
        p.settings()
        need((target/'scripts/reel-cups.mts').read_bytes()==r.blob(head,'scripts/reel-cups.mts'),'pilot drift')
        return pilot(target,mode)
    manifest(head)
    old_commit=r.git('rev-parse','--verify',old.name+'^{commit}').decode().strip()
    r.git('merge-base','--is-ancestor',old_commit,BASE)
    r.git('merge-base','--is-ancestor','2063964d22060e156cd74efdec37b80778c070a1',old_commit)
    p.s.BASE=BASE
    y.OLD=h.OLD=b.n.PREVIOUS=m.PREVIOUS=old
    y.TOOLS=y.TOOLS | st.TOOLS | TOOLS
    y.FILES,y.out=FILES,out
    p.timers(active)
    p.settings()
    applied=migrated()
    if active==target:
        y.check(save,head,target,True)
        need(applied and UNIT.read_bytes()==service(target),'pilot integrity')
        if mode=='rollback':
            need(r.sql("""SELECT count(*) FROM reel_jobs WHERE state IN ('queued','directing','render','rendering')
                       OR inspection IN ('queued','running');""")=='0','busy')
            remove(target)
            return y.switch(save,head,target,False)
        need(alive(),'worker check')
        x.probes(True)
        out('VERIFIED',target.name)
        return
    need(mode in ('check','prepare','ship'),'inactive release')
    need(not os.path.lexists(UNIT) and r.show(UNIT.name,'LoadState')=='not-found','worker exists')
    need(not (old/'db/migrations'/MIG).exists(),'existing migration file')
    safe_env()
    service(target)
    r.services(old)
    p.v.check_sources(old,sorted(FILES))
    out('PREFLIGHT_OK',len(FILES))
    if mode=='check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target),'missing checkpoint')
        r.TESTS=TESTS
        r.stage(old,target,save,head,sorted(FILES),app_only=True)
        m.snapshot_workers(save,target)
    y.check(save,head,target,False)
    pilot(target,'source')
    out('PREPARED',target.name)
    if mode=='ship':
        p.g.ready()
        r.MIGRATION,r.migrated=MIG,migrated
        r.migrate(target,save)
        need(migrated(),'migration failed')
        p.v.check_sources(old,sorted(FILES))
        try:
            with UNIT.open('xb') as fd:
                fd.write(service(target))
            r.run('systemctl','daemon-reload')
            r.run('systemctl','enable','--now',UNIT.name)
            for _ in range(14):
                if alive(): break
                time.sleep(1)
            need(alive(),'worker heartbeat')
            out('WORKER_OK','metadata+database')
            y.switch(save,head,target,True)
        except BaseException:
            if r.working(r.WEB)==old and UNIT.exists(): remove(target)
            raise
        out('LIVE_WORKER',alive())
if __name__ == '__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        need(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
             and socket.gethostname().split('.')[0] == 'unda-prod-01', 'server only')
        need(len(sys.argv) in (1, 2), 'arguments')
        with open('/run/lock/unda-public.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            main(sys.argv[1] if len(sys.argv) == 2 else 'check')
    except Exception as exc:
        out('STOP', str(exc)[:160] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
