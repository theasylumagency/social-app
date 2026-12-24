"""UNDA direct Facebook pilot. bash m check|prepare|ship|verify|rollback.

check and prepare never change the live release. Only ship runs the additive
migration. Rollback removes the web unit's drop-in and restores the previous
site and service files. It keeps customer data, the migration and secret file.
"""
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


def load(filename):
    spec = importlib.util.spec_from_file_location('pilot_' + filename[:-3], HERE.with_name(filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


z = load('z.py')
i = load('i.py')
proxy = load('meta-proxy.py')
s, r, g, v, need, out = z.s, z.r, z.g, z.v, z.need, z.out
s.BASE = 'bd888531d2db4227a6095c8862d9ae3b74294677'
PREVIOUS = r.ROOT / '734666c3fae5'
ENV = Path('/etc/unda/meta-trial.env')
DROP = r.WEB.with_name(r.WEB.name + '.d') / '90-meta-trial.conf'
SETTING = b'[Service]\nEnvironmentFile=/etc/unda/meta-trial.env\n'
MIGRATION = '0046_meta_trial.sql'
TESTS = ['tests/meta-graph.test.mts', 'tests/meta-trial-view.test.mts']
REQUIRED = {'db/migrations/' + MIGRATION, 'scripts/meta-env.py', *TESTS,
            'src/infrastructure/meta/graph.ts', 'src/infrastructure/meta/pilot.ts',
            'src/infrastructure/postgres/meta-trial-store.ts', 'src/infrastructure/web/meta-trial-view.ts',
            'src/app/_server/meta-trial.ts', 'src/app/cabinet/page.tsx',
            'src/app/api/meta/trial/route.ts', 'src/app/api/meta/callback/route.ts'}
HELPERS = {'m', 'm.py', 'ms', 'ms.py', 'meta-proxy.py'}
EXTRA = re.compile(r'(?:tests/meta-[a-z.-]+\.mts|src/infrastructure/web/meta-trial(?:-[a-z-]+)?\.ts)')
WORKERS = {'pay': v.worker, 'events': z.unit}
TIMERS = (z.clock.name, v.timer)
ENV_KEYS = {'META_APP_SECRET', 'META_TRIAL_KEY', 'META_TRIAL_ENABLED',
            'META_TRIAL_OWNER_ID', 'META_TRIAL_BRAND_ID', 'META_TRIAL_PAGE_ID'}
probe_once = r.probe


def probe(*args):
    # Several negative form checks share the existing 10 requests/minute limit.
    # Respect its refill interval on consecutive prepare / ship / verify calls.
    answer = probe_once(*args)
    if answer == '429':
        time.sleep(7)
        answer = probe_once(*args)
    return answer


def manifest(head):
    r.git('merge-base', '--is-ancestor', s.BASE, head)
    for f in (HERE, HERE.with_name('m'), HERE.with_name('meta-proxy.py'), z.path, i.here, v.SCRIPT, s.SCRIPT, *s.HELPERS):
        need(f.is_file() and not f.is_symlink() and f.read_bytes() == r.blob(head, f.name), 'script drift ' + f.name)
    need(not r.git('diff', '--name-only', '--no-renames', '--diff-filter=DT', s.BASE, head), 'unexpected deletion')
    files = []
    for name in r.git('diff', '--name-only', '--no-renames', '-z', s.BASE, head).decode().split('\0'):
        if not name or name in HELPERS or name.startswith('docs/'):
            continue
        need((name in REQUIRED or EXTRA.fullmatch(name)) and name not in r.HOST_OWNED, 'unexpected path ' + name)
        need(r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '), 'file mode ' + name)
        files.append(name)
    need(REQUIRED.issubset(files), 'incomplete manifest')
    return files


def migrated():
    need(v.schema(), 'pilot schema')
    names = r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0046%';").splitlines()
    need(names in ([], [MIGRATION]), 'another migration 0046')
    tables = r.sql("""SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname IN ('meta_trial_attempts','meta_trial_selections');""")
    need(tables == ('2' if names else '0'), 'trial migration mismatch')
    if names:
        r.sql("""BEGIN READ ONLY;
          SELECT state_hash,owner_id,brand_id,session_hash,created_at,consumed_at FROM meta_trial_attempts LIMIT 0;
          SELECT id_hash,state_hash,ciphertext,iv,tag,expires_at FROM meta_trial_selections LIMIT 0; COMMIT;""")
    return bool(names)


def secure_dir(path):
    st = path.lstat()
    need(path.is_dir() and path.resolve() == path and st.st_uid == 0 and not st.st_mode & 0o022, 'unsafe configuration directory')


def environment(head, active=False):
    # The provisioning script checks root:root 0600, exact key set, active brand,
    # verified session owner, Page and guest isolation. No secret is passed as argv.
    script = HERE.parent / 'scripts/meta-env.py'
    need(script.resolve() == script and script.read_bytes() == r.blob(head, 'scripts/meta-env.py'), 'environment script drift')
    result = r.run('/usr/bin/python3', '-I', '-B', script, 'verify')
    need(b'META_ENV_VALID true' in result, 'run bash ms verify')
    if active:
        values = dict(line.split('=', 1) for line in ENV.read_text().splitlines())
        live = r.environment()
        need(set(values) == ENV_KEYS and all(live.get(k) == val for k, val in values.items()), 'trial settings did not load')


def dropin(active):
    secure_dir(DROP.parent)
    if active:
        need(DROP.is_file() and not DROP.is_symlink() and DROP.stat().st_uid == 0
             and DROP.read_bytes() == SETTING, 'trial drop-in drift')
    else:
        need(not os.path.lexists(DROP), 'trial drop-in exists')


def health(head, folder, active):
    g.inspect_site(folder, True)
    z.enabled(folder)
    z.checks(folder)
    need(all(r.working(unit) == folder for unit in WORKERS.values()), 'service path mismatch')
    need(r.environment().get('UNDA_VISUAL_PILOT_EMAILS'), 'cardless pilot')
    need(r.app('/usr/bin/python3', '-I', folder / z.hook, 'check').strip() == b'ACCOUNT_ENV_OK', 'account sync')
    dropin(active)
    if active:
        need(migrated(), 'missing migration')
        environment(head, True)
        for path in ('/api/meta/trial', '/api/meta/callback'):
            need(r.probe(path) == '404', 'anonymous GET ' + path)
        need(r.probe('/api/meta/trial', 'http_code', '-H', 'Origin: https://example.invalid',
                     '-d', 'action=start') == '403', 'cross-origin trial POST')
        out('META_PRIVATE_ROUTES_OK')
    else:
        need(not ENV_KEYS.intersection(r.environment()), 'existing Meta environment')


def candidate(original):
    # Only meta-proxy.py constructs proxy changes. The launch gate must be identical.
    new = proxy.proxy(original)
    for key in ('MAP', 'RULE'):
        pat = r'(?ms)^# BEGIN UNDA PRIVATE ' + key + r'\n.*?^# END UNDA PRIVATE ' + key + r'\n'
        old_parts = re.findall(pat, original)
        need(len(old_parts) == 1 and old_parts == re.findall(pat, new), 'private gate drift')
    need(new != original, 'missing trial paths')
    return new


def snapshot_workers(save, target):
    for key, path in WORKERS.items():
        need(path.is_file() and not path.is_symlink() and path.stat().st_uid == 0, 'worker ownership')
        old = path.read_bytes()
        marker = ('WorkingDirectory=' + str(PREVIOUS) + '\n').encode()
        need(old.count(marker) == 1, 'worker path drift')
        (save / key).write_bytes(old)
        (save / ('next-' + key)).write_bytes(old.replace(marker, ('WorkingDirectory=' + str(target) + '\n').encode()))


def checkpoint(save, head, target, files, active):
    need(save.is_dir() and not save.is_symlink() and save.stat().st_uid == 0 and not save.stat().st_mode & 0o077
         and (save / 'commit').read_text() == head and (save / 'previous').read_text() == str(PREVIOUS), 'checkpoint')
    r.validate(PREVIOUS)
    r.validate(target)
    for name in files:
        need((target / name).read_bytes() == r.blob(head, name), 'stage drift ' + name)
    for route in ('trial', 'callback'):
        need((target / ('.next/server/app/api/meta/' + route + '/route.js')).is_file(), 'missing route build ' + route)
    expected = candidate((save / 'site').read_text()).encode()
    need(expected == (save / 'next-site').read_bytes() == (target / r.CONF).read_bytes(), 'proxy drift')
    need(r.admin_setting() == (save / 'previous-admin').read_bytes(), 'admin drift')
    prefix = 'next-' if active else ''
    s.host_unchanged(save, prefix)
    for key, path in WORKERS.items():
        need(path.is_file() and not path.is_symlink() and path.read_bytes() == (save / (prefix + key)).read_bytes(), 'worker drift')
    dropin(active)


def apply(head, save, folder, forward):
    prefix = 'next-' if forward else ''
    if forward:
        environment(head)
        if not os.path.lexists(DROP):
            r.install(SETTING, DROP, r.WEB)
        dropin(True)
    elif os.path.lexists(DROP):
        dropin(True)
        DROP.unlink()
    for key, path in WORKERS.items():
        r.install((save / (prefix + key)).read_bytes(), path, path)
    # The candidate has already passed a private nginx -t before build.
    r.install((save / (prefix + 'site')).read_bytes(), r.SITE, r.SITE)
    r.run('nginx', '-t')
    g.restart(save, folder, forward)
    r.run('systemctl', 'reload', 'nginx')
    time.sleep(1)


def pause():
    r.run('systemctl', 'stop', *TIMERS)
    for _ in range(100):
        if all(r.show(unit.name, 'ActiveState') == 'inactive' for unit in WORKERS.values()):
            return
        time.sleep(1)
    raise RuntimeError('worker busy')


def resume():
    r.run('systemctl', 'start', *TIMERS)


def switch(save, head, target, files, forward):
    old, new = (PREVIOUS, target) if forward else (target, PREVIOUS)
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        try:
            pause()
            g.ready()
            r.services(old)
            checkpoint(save, head, target, files, not forward)
            try:
                apply(head, save, new, forward)
                resume()
                health(head, new, forward)
                checkpoint(save, head, target, files, forward)
            except BaseException:
                out('META_RESTORING', old.name)
                pause()
                apply(head, save, old, not forward)
                resume()
                health(head, old, not forward)
                checkpoint(save, head, target, files, not forward)
                out('META_RESTORED', old.name)
                raise
        finally:
            resume()
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback'), 'mode')
    r.probe = probe
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    files = manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-meta-' + target.name)
    current = r.working(r.WEB)
    out('META', current.name, '->', target.name, len(files), 'files')
    need(current in (PREVIOUS, target) and target != PREVIOUS, 'live version changed')
    if mode == 'rollback':
        need(current == target, 'inactive version')
        checkpoint(save, head, target, files, True)
        switch(save, head, target, files, False)
        out('META_ROLLED_BACK', PREVIOUS.name)
        return
    health(head, current, current == target)
    if current == target:
        checkpoint(save, head, target, files, True)
        out('META_VERIFIED', target.name)
        if mode == "verify":
            out('META_ATTEMPTS_CONSUMED_SELECTIONS', r.sql("""BEGIN READ ONLY;
                SELECT count(*),count(consumed_at),(SELECT count(*) FROM meta_trial_selections)
                FROM meta_trial_attempts WHERE created_at>now()-interval '1 hour'; COMMIT;"""))
            data=""
            try:
                data=r.run("journalctl","-u",r.WEB.name,"-o","cat","--since=-20min","--no-pager","--grep=UNDA_META_TRIAL").decode(errors="ignore")
            except RuntimeError:
                pass
            for line in data.splitlines()[-4:]:
                if re.fullmatch(r"UNDA_META_TRIAL (callback|selection|form) (configuration|input|response|unavailable|denied|mismatch|limit|request)",line):
                    out(line)
        return
    need(mode != 'verify', 'not active')
    proxy.check()
    i.probe(r.blob(head, i.page), True)
    candidate(r.SITE.read_text())
    v.check_sources(current, files)
    r.connection(current)
    out('META_PREFLIGHT_OK migration', migrated())
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = TESTS
        r.proxy = candidate
        r.stage(current, target, save, head, files, app_only=False)
        snapshot_workers(save, target)
    checkpoint(save, head, target, files, False)
    if mode == 'prepare':
        out('META_PREPARED', target.name)
        return
    environment(head)
    g.ready()
    # Use the previous, verified pg_dump+pg_restore procedure with only this migration.
    r.MIGRATION, r.migrated = MIGRATION, migrated
    r.migrate(target, save)
    r.data_check(target, save)
    v.check_sources(current, files)
    switch(save, head, target, files, True)
    out('META_LIVE', target.name)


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
    except Exception as e:
        out('META_STOP', str(e)[:160] if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
