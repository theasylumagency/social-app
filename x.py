"""UNDA Facebook formats. bash x check|prepare|ship|verify|diag|rollback.

prepare stages privately and tests the build and nginx. Only ship migrates
and switches. Rollback keeps beta, credentials, 0048 and all Facebook data.
No probe follows a Facebook URL, reads actual media or publishes anything.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import secrets
import signal
import socket
import sys

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('previous_patch', here.with_name('hf.py'))
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
p, b, m, r, need = h.p, h.b, h.m, h.r, h.need

# The tooling head and the last installed application are different commits.
p.s.BASE = '88179987abbec66248779fe4a7449503ef617d42'
BUILT = '831c6e2c4bb969447d68dd2172d3c7adb34665a7'
OLD = p.PREVIOUS = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BUILT[:12]
MIGRATION = '0048_facebook_formats.sql'
FILES = {
    'db/migrations/' + MIGRATION,
    'src/app/api/meta/media/[key]/route.ts', 'src/app/_server/facebook.ts',
    'src/infrastructure/meta/facebook.ts', 'src/infrastructure/meta/facebook-types.ts',
    'src/infrastructure/postgres/facebook-store.ts',
    'src/infrastructure/web/facebook-view.ts', 'src/infrastructure/web/facebook-flow.ts',
    *p.TESTS, 'tests/facebook-store.integration.test.mts',
}
# Reuse p.manifest's exact git diff, source modes and helper integrity checks.
p.HELPERS = p.HELPERS | p.DEPLOY | h.TOOLS
p.DEPLOY, p.FILES = {'x', 'x.py'}, FILES


def out(*args):
    p.out('FB_FORMATS', *args)


def old_site():
    backup = r.BACKUPS / ('unda-fb-patch-' + OLD.name)
    need(backup.is_dir() and backup.resolve() == backup and backup.stat().st_uid == 0
         and not backup.stat().st_mode & 0o077 and (backup / 'commit').read_text() == BUILT,
         'previous checkpoint')
    site = (backup / 'next-site').read_text()
    need(site == (backup / 'site').read_text() == (OLD / r.CONF).read_text(), 'previous site drift')
    return site


def candidate(site):
    need(site.count('auth_request /__unda_beta_check;') == 1 and site.count('# BEGIN UNDA BETA') == 1
         and 'unda_launch_' not in site and '/api/meta/media' not in site, 'closed beta gate')
    for path in ('trial', 'review'):
        marker = '    location = /api/meta/' + path + ' {\n'
        need(site.count(marker) == 1, 'unexpected location ' + path)
        left, rest = site.split(marker)
        body, end, right = rest.partition('\n    }')
        need(end and ('auth_request off;' in body) == (path == 'review') and
             all(body.count(rule) == 1 for rule in (
                 'limit_except GET POST { deny all; }', 'access_log off;', 'error_log /dev/null crit;',
                 'limit_req zone=unda_form ', 'limit_req zone=unda_general ', 'client_max_body_size 4m;',
                 'proxy_read_timeout 90s;', 'proxy_pass http://127.0.0.1:3000;')), 'unexpected policy ' + path)
        if path == 'trial':
            site = left + marker + body.replace('client_max_body_size 4m;', 'client_max_body_size 12m;') + end + right
    rate = re.findall(r'^\s*(limit_req zone=unda_general [^;{}\n]+;)\s*$', body, re.M)
    need(len(rate) == 1, 'media limiter')
    # GET also permits HEAD in nginx. Reject non-canonical URI spellings and
    # queries. No client headers (cookies, authorization, rewrites) reach Next.
    # Keep parent security headers. The route itself supplies Cache-Control.
    media = '''    location ~ "^/api/meta/media/[A-Za-z0-9_-]{43}$" {
        auth_request off;
        access_log off;
        error_log /dev/null crit;
        if ($request_uri != $uri) { return 404; }
        limit_except GET { deny all; }
        %s
        proxy_cache off;
        proxy_buffering off;
        proxy_pass_request_body off;
        proxy_pass_request_headers off;
        proxy_set_header Host app.unda.pro;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Content-Length "";
        proxy_set_header Connection "";
        proxy_read_timeout 20s;
        proxy_pass http://127.0.0.1:3000;
    }
''' % rate[0]
    return site.replace(marker, media + marker)


p.old_site, p.candidate = old_site, candidate


def migrated():
    need(p.migrated(), 'missing Facebook schema')
    names = r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0048%';").splitlines()
    need(names in ([], [MIGRATION]), 'conflicting migration 0048')
    fields = r.sql("""SELECT to_regclass('public.facebook_card_media') IS NOT NULL, count(*)
        FROM pg_attribute WHERE attrelid='public.facebook_posts'::regclass AND NOT attisdropped
        AND attname IN ('scheduled_at','cards');""")
    need(fields == ('t|2' if names else 'f|0'), 'partial formats schema')
    if names:
        r.sql("""BEGIN READ ONLY;
            SELECT scheduled_at, cards FROM facebook_posts LIMIT 0;
            SELECT image, post, photo, mime FROM facebook_card_media LIMIT 0;
            COMMIT;""")
    return bool(names)


def media_probes(direct):
    host = 'http://127.0.0.1:3000' if direct else r.ORIGIN
    path = '/api/meta/media/' + secrets.token_urlsafe(32)

    def request(url, expected, *method, check_cache=False):
        raw = p.run_probe('curl', '-q', '--noproxy', '*', '--http1.1', '--resolve', 'app.unda.pro:443:127.0.0.1',
                          '--interface', '127.0.0.2', '-sS', '--max-time', '12', '-D', '-', '-o', '/dev/null',
                          '-H', 'Host: app.unda.pro', '-H', 'X-Forwarded-Proto: https', *method, host + url)
        status = int(raw.split()[1])
        need(status in expected, 'media response ' + str(status))
        if check_cache:
            need(re.search(rb'(?im)^cache-control:[^\r\n]*\bno-store\b', raw)
                 and not re.search(rb'(?im)^(set-cookie|location):', raw), 'media response policy')

    request(path, {404}, check_cache=True)
    request(path, {404}, '--head', check_cache=True)
    if not direct:
        request(path, {403, 405}, '-X', 'POST')
        request(path + '?invalid=1', {404})
        for other in (path[:-1], path + 'A', path + '/extra', '/api/meta/media/file.jpg'):
            request(other, {401, 403, 404})
    out('MEDIA_OK', 'local' if direct else 'HTTPS')


def probes(formats, direct=False):
    before = h.owner()
    p.probe.probes(p.run_probe, need, out, b.account(), direct=direct)
    if formats:
        media_probes(direct)
    need(h.owner() == before, 'owner connection changed')


def rollback_guard():
    # 831c would interpret a carousel or a future draft as an ordinary post.
    # Keep the new release and all submitted previews intact in that case.
    counts = r.sql("""SELECT count(*) FILTER (WHERE status='draft'),
        count(*) FILTER (WHERE status='scheduled'), count(*) FILTER (WHERE cards IS NOT NULL)
        FROM facebook_posts WHERE cards IS NOT NULL OR scheduled_at IS NOT NULL;""")
    need(re.fullmatch(r'\d+\|\d+\|\d+', counts), 'rollback counters')
    if counts != '0|0|0':
        out('ROLLBACK_FORMAT_DRAFT_SCHEDULED_CARDS', counts)
    need(counts.split('|')[0] == '0', 'rollback blocked by carousel or scheduled drafts')


def switch(save, head, target, forward):
    old, new = (OLD, target) if forward else (target, OLD)
    p.check(save, head, target, not forward)
    p.g.ready()
    before = h.owner()
    if forward:
        r.MIGRATION, r.migrated = MIGRATION, migrated
        r.migrate(target, save)
        p.v.check_sources(OLD, sorted(FILES))
    need(migrated(), 'missing migration 0048')
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        m.pause()
        p.g.ready()
        p.check(save, head, target, not forward)
        need(r.sql("""SELECT count(*) FROM facebook_posts WHERE status='sending'
             AND claimed_at>clock_timestamp()-interval '3 minutes';""") == '0', 'post in progress')
        need(before == h.owner(), 'owner connection changed')
        if not forward:
            rollback_guard()
        try:
            if not forward:
                b.reload_site(save, False)
            b.restart(save, new, forward)
            probes(forward, direct=True)
            if forward:
                b.reload_site(save, True)
            p.check(save, head, target, forward)
            probes(forward)
            need(before == h.owner(), 'owner connection changed')
        except BaseException:
            out('RECOVERING', old.name)
            if forward:
                rollback_guard()
                try:
                    b.reload_site(save, False)
                finally:
                    b.restart(save, OLD, False)
            else:
                b.restart(save, target, True)
                b.reload_site(save, True)
            p.check(save, head, target, not forward)
            probes(not forward)
            out('RESTORED', old.name)
            raise
    finally:
        try:
            m.resume()
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    p.timers(new)
    out('LIVE' if forward else 'ROLLED_BACK', new.name)


def diagnostics():
    p.diagnostics()
    counts = r.sql("""SELECT count(*) FILTER (WHERE scheduled_at IS NOT NULL),
        count(*) FILTER (WHERE photo IS NOT NULL), (SELECT count(*) FROM facebook_card_media)
        FROM facebook_posts;""")
    need(re.fullmatch(r'\d+\|\d+\|\d+', counts), 'format counters')
    out('WITH_SCHEDULE_PHOTO_MEDIA_ROWS', counts)


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback', 'diag'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    p.manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-fb-formats-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active version')
    out(active.name, '->', target.name, len(FILES), 'files')
    p.timers(active)
    if active == target:
        p.check(save, head, target, True)
        need(migrated(), 'missing schema')
        if mode == 'rollback':
            return switch(save, head, target, False)
        if mode != 'diag':
            probes(True)
            out('VERIFIED', target.name)
        return diagnostics()
    need(mode not in ('rollback', 'verify', 'diag'), 'inactive release')
    r.services(OLD)
    p.settings()
    need(all(r.working(unit) == OLD for unit in m.WORKERS.values()), 'worker directory')
    need(r.SITE.read_text() == old_site(), 'active site drift')
    candidate(old_site())
    p.v.check_sources(OLD, sorted(FILES))
    need(not os.path.lexists(OLD / 'db/migrations' / MIGRATION), 'migration source drift')
    out('PREFLIGHT_OK migration', migrated())
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS, r.proxy = p.TESTS, candidate  # provider, view and flow units only
        r.stage(OLD, target, save, head, sorted(FILES))
        m.snapshot_workers(save, target)
    p.check(save, head, target, False)
    out('PREPARED', target.name)
    if mode == 'ship':
        switch(save, head, target, True)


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
