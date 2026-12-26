"""Toggle manual Instagram transfers on the verified UNDA channels release.

bash iv check|on|off. No provider writes, migrations, uploads or credential
changes. Only the web process restarts. Keep extra pilots disabled while this
specific account is pinned. Roll back the new setting if an activation fails.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import signal
import socket
import sys
import tempfile
import time

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('channels', HERE.with_name('im.py'))
im = importlib.util.module_from_spec(spec)
spec.loader.exec_module(im)
r, need = im.r, im.need
BASE = '7153ba7cdcf78308664228fff4eb199e9e1bd39f'
WEB = r.WEB.name
ROOT = r.ROOT / BASE[:12]
DROP = im.m.DROP.with_name('91-unda-instagram.conf')
IG = '17841449780554151'
PAGE = '1549294398259662'
SETTINGS = {
    'META_INSTAGRAM_CONFIG_ID': '2994863217553205',
    'META_TRIAL_INSTAGRAM_ID': IG,
    'META_TRIAL_INSTAGRAM_USERNAME': 'unda_pro',
    'META_TRIAL_BRANDS': '[]',
    'META_INSTAGRAM_TRANSFER': 'true',
}
BODY = ('[Service]\n' + ''.join(f'Environment={k}={v}\n' for k,v in SETTINGS.items())).encode()


def installed():
    im.m.secure_dir(DROP.parent)
    if not os.path.lexists(DROP):
        return False
    st = DROP.lstat()
    need(DROP.is_file() and DROP.resolve() == DROP and st.st_uid == st.st_gid == 0
         and st.st_nlink == 1 and not st.st_mode & 0o022 and DROP.read_bytes() == BODY,
         'unexpected Instagram settings')
    return True


def verify(active, check_grant=True):
    need(r.working(r.WEB) == ROOT and installed() == active, 'version or setting changed')
    r.services(ROOT)
    im.p.settings()
    im.rf.worker(ROOT)
    im.rr.safe_env()
    env = r.environment()
    need(env.get('UNDA_ACCESS_MODE') == 'closed-beta' and env.get('BILLING_MODE') == 'flitt-sandbox'
         and env.get('SOCIAL_PUBLISHING_ENABLED', 'false') == 'false'
         and env.get('META_TRIAL_ENABLED') == 'true' and env.get('META_TRIAL_PAGE_ID') == PAGE
         and 'META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED' not in env, 'pilot settings')
    need({k: env[k] for k in SETTINGS if k in env} == (SETTINGS if active else {}), 'transfer flags')
    if check_grant:
        ids = r.sql("""SELECT i.owner_id,i.brand_id
          FROM ig_trial_connections i JOIN facebook_spaces s
          ON s.owner_id=i.owner_id AND s.brand_id=i.brand_id AND s.expires_at IS NULL
          WHERE i.page_id='1549294398259662' AND s.page->>'id'=i.page_id
            AND s.page->>'businessId'='4568349533377368'
            AND i.account->>'pageId'=i.page_id AND i.account->>'id'='17841449780554151'
            AND lower(i.account->>'username')='unda_pro' AND i.account->>'accountType'='UNKNOWN';""")
        need(ids == env['META_TRIAL_OWNER_ID'] + '|' + env['META_TRIAL_BRAND_ID'], 'UNDA account pairing')
        need(r.sql("SELECT count(*) FROM ig_trial_connections;") == '1', 'other Instagram pilot')
    print('INSTAGRAM', 'MANUAL_ON' if active else 'TRANSFER_OFF', 'BETA_OK', flush=True)


def idle():
    im.p.g.ready()
    im.rf.idle()
    need(r.sql("""SELECT count(*) FROM direct_channel_jobs
      WHERE state IN ('preparing','waiting','publishing','processing');""") == '0', 'channel in progress')
    need(r.sql("""SELECT count(*) FROM facebook_posts WHERE status='sending'
      AND claimed_at>clock_timestamp()-interval '3 minutes';""") == '0', 'Facebook in progress')


def write(active):
    if active == installed():
        return
    if not active:
        DROP.unlink()
        return
    with tempfile.NamedTemporaryFile(dir=DROP.parent) as f:
        f.write(BODY)
        f.flush()
        os.fsync(f.fileno())
        os.link(f.name, DROP)


def restart(active):
    r.run('systemctl', 'daemon-reload')
    r.run('systemctl', 'restart', WEB)
    for _ in range(30):
        try:
            if r.probe('/login') == '200':
                break
        except RuntimeError:
            pass
        time.sleep(1)
    else:
        raise RuntimeError('web unavailable')
    verify(active, active)
    im.x.probes(True)


def main(mode):
    need(mode in ('check','on','off'), 'action')
    head = r.git('rev-parse','HEAD').decode().strip()
    need(r.git('rev-parse','HEAD^').decode().strip() == BASE and
         set(r.git('diff','--name-only',BASE,head).decode().splitlines()) == {'iv','iv.py'}, 'tool version')
    for name in ('iv','iv.py'):
        path = HERE.with_name(name)
        need(path.resolve() == path and path.read_bytes() == r.blob(head,name), 'tool drift')
    files = im.manifest(BASE)
    for name in files:
        need((ROOT/name).read_bytes() == r.blob(BASE,name), 'unexpected release files')
    need(im.migrated(), 'channel schema')
    before = installed()
    verify(before, mode != 'off')
    if mode == 'check' or (mode == 'on') == before:
        return
    idle()
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        try:
            write(not before)
            restart(not before)
        except BaseException:
            if not before:
                print('INSTAGRAM REVERTING', flush=True)
                write(False)
                restart(False)
            raise
        print('INSTAGRAM VERIFIED', flush=True)
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)


if __name__ == '__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        need(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu'
             and socket.gethostname().split('.')[0]=='unda-prod-01', 'server only')
        need(len(sys.argv) in (1,2), 'arguments')
        with open('/run/lock/unda-public.lock','a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            main(sys.argv[1] if len(sys.argv)==2 else 'check')
    except Exception as exc:
        print('INSTAGRAM STOP', str(exc)[:110] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
