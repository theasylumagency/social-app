"""Closed-beta Facebook Page cycle. bash p check|prepare|ship|verify|diag|rollback.
Ship applies 0047 after a verified backup. Rollback keeps the additive tables,
beta login and Meta credentials. No probe follows an OAuth link or sends a post.
"""
import base64
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import signal
import socket
import sys
import time

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('closed_beta', HERE.with_name('b.py'))
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
m, r, s, v, z, g, need, out = b.m, b.r, b.s, b.v, b.z, b.g, b.need, b.out
probe = m.load('facebook-probe.py')
# The last beta tooling commit reused the application built at b4d914b74210.
s.BASE = '3c145d33b26ea28e306b15dfe3e0a5f9c6ce5ab5'
BUILT = 'b4d914b74210ccc72bc53dd9a9b03f8fd67cfea3'
PREVIOUS = m.PREVIOUS = r.ROOT / BUILT[:12]
MIGRATION = '0047_direct_facebook.sql'
TESTS = ['tests/facebook-' + name + '.test.mts' for name in ('provider', 'view', 'flow')]
FILES = {
    *TESTS, 'tests/facebook-store.integration.test.mts', 'db/migrations/' + MIGRATION,
    'src/app/_server/facebook.ts', 'src/app/cabinet/page.tsx',
    'src/app/api/meta/trial/route.ts', 'src/app/api/meta/review/route.ts', 'src/app/api/meta/callback/route.ts',
    'src/app/beta/login/route.ts', 'src/app/beta/logout/route.ts',
    'src/infrastructure/meta/facebook.ts', 'src/infrastructure/meta/facebook-types.ts',
    'src/infrastructure/web/facebook-flow.ts', 'src/infrastructure/web/facebook-view.ts',
    'src/infrastructure/postgres/facebook-store.ts',
}
DEPLOY = {'p', 'p.py', 'facebook-probe.py'}
HELPERS = {'b.py', 'beta-proxy.py', 'beta-probe.py', 'n.py', 'm.py', 'meta-proxy.py', 'i.py', 'z.py', 'v.py',
           'release-study.py', 'release-offers.py', 'graphite.py', 'ux.py'}


def manifest(head):
    r.git('merge-base', '--is-ancestor', s.BASE, head)
    changes = set(r.git('diff', '--no-renames', '--name-only', '-z', s.BASE, head).decode().split('\0')) - {''}
    need(changes == FILES | DEPLOY, 'release manifest')
    for name in DEPLOY | HELPERS:
        path = HERE.with_name(name)
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'deployment file drift ' + name)
    for name in FILES:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '),
             'application file type ' + name)


def candidate(site):
    need(site.count('auth_request /__unda_beta_check;') == 1 and site.count('# BEGIN UNDA BETA') == 1
         and 'unda_launch_' not in site, 'closed beta gate')
    for path in ('trial', 'review'):
        marker = '    location = /api/meta/' + path + ' {\n'
        need(site.count(marker) == 1, 'unexpected location ' + path)
        left, rest = site.split(marker)
        body, end, right = rest.partition('\n    }')
        need(end and ('auth_request off;' in body) == (path == 'review') and
             all(body.count(rule) == 1 for rule in (
                 'limit_except GET POST { deny all; }', 'access_log off;', 'error_log /dev/null crit;',
                 'limit_req zone=unda_form ', 'limit_req zone=unda_general ', 'client_max_body_size 2k;',
                 'proxy_read_timeout 40s;', 'proxy_pass http://127.0.0.1:3000;')), 'unexpected policy ' + path)
        body = body.replace('client_max_body_size 2k;', 'client_max_body_size 4m;')
        site = left + marker + body.replace('proxy_read_timeout 40s;', 'proxy_read_timeout 90s;') + end + right
    return site


def migrated():
    need(m.migrated(), 'missing Meta trial schema')
    names = r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0047%';").splitlines()
    need(names in ([], [MIGRATION]), 'conflicting migration 0047')
    tables = r.sql("""SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname IN ('facebook_spaces','facebook_authorizations','facebook_posts');""")
    need(tables == ('3' if names else '0'), 'partial Facebook schema')
    if names:
        r.sql("""BEGIN READ ONLY;
            SELECT space,owner_id,brand_id,expires_at,page,ciphertext,iv,tag FROM facebook_spaces LIMIT 0;
            SELECT state_hash,space,session_hash,phase,created_at,expires_at,choice_hash,ciphertext,iv,tag
              FROM facebook_authorizations LIMIT 0;
            SELECT id,space,page,message,photo,mime,content_hash,status,created_at,claimed_at,published_at,
              post_id,result,measured_at FROM facebook_posts LIMIT 0;
            COMMIT;""")
    return bool(names)


def settings():
    m.secure_dir(b.cfg.parent)
    m.dropin(True)
    st = m.ENV.lstat()
    need(m.ENV.resolve() == m.ENV and m.ENV.is_file() and st.st_uid == st.st_gid == 0
         and st.st_nlink == 1 and st.st_mode & 0o777 == 0o600 and st.st_size < 1024, 'Meta file')
    data = dict(line.split('=', 1) for line in m.ENV.read_text().splitlines())
    env = r.environment()
    need(set(data) == m.ENV_KEYS and all(env.get(k) == val for k, val in data.items())
         and env.get('BETTER_AUTH_URL', '').rstrip('/') == r.ORIGIN
         and re.fullmatch(r'[A-Fa-f0-9]{32}', data['META_APP_SECRET'])
         and len(base64.b64decode(data['META_TRIAL_KEY'], validate=True)) == 32, 'Meta settings')
    b.account()


def timers(folder):
    z.enabled(folder)
    need(r.show(v.timer, 'ActiveState') == 'active', 'payments timer')


def old_site():
    backup = r.BACKUPS / ('unda-beta-' + PREVIOUS.name)
    need(backup.resolve() == backup and backup.stat().st_uid == 0 and not backup.stat().st_mode & 0o077
         and (backup / 'commit').read_text() == BUILT, 'previous beta checkpoint')
    site = (backup / 'next-site').read_text()
    need(site == (PREVIOUS / r.CONF).read_text(), 'previous beta site drift')
    return site


def check(save, head, target, active):
    need(save.is_dir() and save.resolve() == save and save.stat().st_uid == 0 and not save.stat().st_mode & 0o077
         and (save / 'commit').read_text() == head and (save / 'previous').read_text() == str(PREVIOUS), 'checkpoint')
    r.validate(PREVIOUS)
    r.validate(target)
    for name in FILES:
        path = target / name
        need(path.resolve() == path and path.read_bytes() == r.blob(head, name), 'stage drift ' + name)
    for name in FILES:
        if name.endswith('/route.ts'):
            need((target / '.next/server' / (name[4:-3] + '.js')).is_file(), 'missing route ' + name)
    old = old_site()
    new = candidate(old)
    need((save / 'site').read_text() == old and (save / 'next-site').read_text() == new == (target / r.CONF).read_text()
         and r.SITE.read_text() == (new if active else old), 'Nginx drift')
    for key, path in b.n.UNITS.items():
        before, after = (save / key).read_bytes(), (save / ('next-' + key)).read_bytes()
        need(before.count(('WorkingDirectory=' + str(PREVIOUS) + '\n').encode()) == 1
             and before.replace(str(PREVIOUS).encode(), str(target).encode()) == after, 'unit candidate ' + key)
        need(path.resolve() == path and path.stat().st_uid == 0 and path.read_bytes() == (after if active else before),
             'unit drift ' + key)
    need(r.admin_setting() == (save / 'previous-admin').read_bytes(), 'admin configuration')
    folder = target if active else PREVIOUS
    r.services(folder)
    need(all(r.working(unit) == folder for unit in m.WORKERS.values()), 'worker directory')
    settings()


def run_probe(*args, **kwargs):
    # A second HTTPS verification can exhaust the existing form burst. Respect
    # the 10/minute refill for these local, non-publishing probes only.
    response = r.run(*args, **kwargs)
    if response.startswith(b'HTTP/1.1 429 '):
        time.sleep(7)
        response = r.run(*args, **kwargs)
    return response


def restore(save, head, target):
    # Both releases require the existing beta account and both service drop-ins.
    try:
        b.reload_site(save, False)
    finally:
        b.restart(save, PREVIOUS, False)
    check(save, head, target, False)
    b.test.probes(run_probe, need, out, b.account())
    out('FACEBOOK_RESTORED', PREVIOUS.name)


def switch(save, head, target, rollback):
    check(save, head, target, rollback)
    g.ready()
    if not rollback:
        r.MIGRATION, r.migrated = MIGRATION, migrated
        r.migrate(target, save)
        v.check_sources(PREVIOUS, sorted(FILES))
    need(migrated(), 'missing Facebook migration')
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        m.pause()
        g.ready()
        check(save, head, target, rollback)
        need(r.sql("""SELECT count(*) FROM facebook_posts WHERE status='sending'
            AND claimed_at>clock_timestamp()-interval '3 minutes';""") == '0', 'Facebook post in progress')
        if rollback:
            restore(save, head, target)
        else:
            try:
                b.restart(save, target, True)
                probe.probes(run_probe, need, out, b.account(), direct=True)
                b.reload_site(save, True)
                probe.probes(run_probe, need, out, b.account())
                check(save, head, target, True)
            except BaseException:
                out('FACEBOOK_RECOVERING')
                restore(save, head, target)
                raise
    finally:
        try:
            m.resume()
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    timers(PREVIOUS if rollback else target)
    out('FACEBOOK_ROLLED_BACK' if rollback else 'FACEBOOK_LIVE', PREVIOUS.name if rollback else target.name)


def diagnostics():
    counts = r.sql("""BEGIN READ ONLY;
        SELECT count(*) FILTER(WHERE owner_id IS NOT NULL AND page IS NOT NULL),
               count(*) FILTER(WHERE expires_at>now() AND page IS NOT NULL),
               (SELECT count(*) FROM facebook_authorizations WHERE phase='pending' AND expires_at>now()),
               (SELECT count(*) FROM facebook_authorizations WHERE phase='selecting' AND expires_at>now())
          FROM facebook_spaces;
        SELECT count(*) FILTER(WHERE status='draft'),count(*) FILTER(WHERE status='sending'),
               count(*) FILTER(WHERE status='unknown'),count(*) FILTER(WHERE status='rejected'),
               count(*) FILTER(WHERE status='published'),count(measured_at)
          FROM facebook_posts;
        COMMIT;""").splitlines()
    need(len(counts) == 2 and re.fullmatch(r'\d+(?:\|\d+){3}', counts[0]) and
         re.fullmatch(r'\d+(?:\|\d+){5}', counts[1]), 'Facebook counters')
    out('FB_MEMBER_REVIEW_PENDING_SELECTING', counts[0])
    out('FB_DRAFT_SENDING_UNKNOWN_REJECTED_PUBLISHED_MEASURED', counts[1])
    # Only accept exact stage and error enums. Never print a provider message,
    # raw log line, page identifier, request URL or credential.
    try:
        logs = r.run('journalctl', '--no-pager', '-u', r.WEB.name, '--since=-20min',
                     '--grep=^UNDA_FACEBOOK ', '-n', '8', '-o', 'cat')
    except RuntimeError:
        return
    event = (rb'UNDA_FACEBOOK (entry|metrics|callback|exchange|choice|connection|discover|start|select|'
             rb'confirm|connect|bind|draft|claim|publish|receipt) '
             rb'(configuration|input|mismatch|empty|expired|permissions|unavailable|denied|unknown|internal)')
    for line in logs.splitlines()[-8:]:
        match = re.fullmatch(event, line)
        if match:
            out('FB_STAGE', match[1].decode('ascii'), match[2].decode('ascii'))


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback', 'diag'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    current = r.working(r.WEB)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-facebook-' + target.name)
    need(current in (PREVIOUS, target) and target != PREVIOUS, 'unexpected release')
    out('FACEBOOK', current.name, '->', target.name)
    timers(current)
    if current == target:
        check(save, head, target, True)
        need(migrated(), 'missing schema')
        if mode == 'rollback':
            return switch(save, head, target, True)
        if mode != 'diag':
            probe.probes(run_probe, need, out, b.account())
            out('FACEBOOK_VERIFIED', target.name)
        return diagnostics()
    need(mode not in ('verify', 'diag', 'rollback'), 'inactive release')
    r.services(PREVIOUS)
    settings()
    need(all(r.working(unit) == PREVIOUS for unit in m.WORKERS.values()), 'worker mismatch')
    need(r.SITE.read_text() == old_site(), 'active site drift')
    candidate(old_site())
    v.check_sources(PREVIOUS, sorted(FILES))
    need(not os.path.lexists(PREVIOUS / 'db/migrations' / MIGRATION), 'migration source drift')
    out('FACEBOOK_PREFLIGHT_OK migration', migrated())
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing release checkpoint')
        r.TESTS = TESTS
        r.proxy = candidate
        r.stage(PREVIOUS, target, save, head, sorted(FILES))
        m.snapshot_workers(save, target)
    check(save, head, target, False)
    out('FACEBOOK_PREPARED', target.name)
    if mode == 'ship':
        switch(save, head, target, False)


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
        out('FACEBOOK_STOP', str(exc)[:160] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
