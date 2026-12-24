"""UNDA Page discovery patch. bash n check|prepare|ship|verify|rollback.
The only live writes are the existing four unit files' release paths.
No migration, proxy reload, credential, drop-in, gate or publishing change.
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
import tempfile

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('pilot_release', HERE.with_name('m.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
r, g, v, z, s, need, out = m.r, m.g, m.v, m.z, m.s, m.need, m.out
s.BASE = '085529e5f946625c571d55418e4755db64e570c5'
PREVIOUS = m.PREVIOUS = r.ROOT / s.BASE[:12]
GRAPH = 'src/infrastructure/meta/graph.ts'
APP = {GRAPH, 'src/infrastructure/meta/pilot.ts', 'src/infrastructure/web/meta-trial.ts', 'src/infrastructure/web/meta-trial-view.ts'}
TEST = re.compile(r'tests/meta-[a-z0-9.-]+\.mts')
UNITS = {'web': r.WEB, 'job': r.JOB, **m.WORKERS}


def manifest(head):
    r.git('merge-base', '--is-ancestor', s.BASE, head)
    for path in (HERE, HERE.with_name('n'), m.HERE, HERE.with_name('meta-proxy.py'), z.path,
                 m.i.here, v.SCRIPT, s.SCRIPT, *s.HELPERS):
        need(path.is_file() and not path.is_symlink() and path.read_bytes() == r.blob(head, path.name),
             'script drift ' + path.name)
    need(not r.git('diff', '--name-only', '--no-renames', '--diff-filter=DT', s.BASE, head), 'unexpected removal')
    files = []
    for name in r.git('diff', '--name-only', '--no-renames', '-z', s.BASE, head).decode().split('\0'):
        # Documentation and offline ad-consent examples do not ship with the read-only trial.
        if name in ('', 'n', 'n.py', 'docs/meta-review.md', 'docs/meta-ads.md',
                    'src/blueprints/social/advertising/promotion-consent.ts', 'tests/promotion-consent.test.mts'):
            continue
        need(name in APP or TEST.fullmatch(name), 'unexpected patch file')
        need(r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '), 'file type')
        files.append(name)
    need(APP.issubset(files), 'incomplete discovery patch')
    return files


def checkpoint(save, head, target, files, active):
    need(save.is_dir() and not save.is_symlink() and save.stat().st_uid == 0 and not save.stat().st_mode & 0o077
         and (save / 'commit').read_text() == head and (save / 'previous').read_text() == str(PREVIOUS), 'checkpoint')
    r.validate(PREVIOUS)
    r.validate(target)
    for name in files:
        need((target / name).read_bytes() == r.blob(head, name), 'stage drift ' + name)
    for route in ('trial', 'callback'):
        need((target / ('.next/server/app/api/meta/' + route + '/route.js')).is_file(), 'route build')
    site = r.SITE.read_bytes()
    need(site == (save / 'site').read_bytes() == (save / 'next-site').read_bytes()
         == (PREVIOUS / r.CONF).read_bytes() == (target / r.CONF).read_bytes(), 'proxy drift')
    need(r.admin_setting() == (save / 'previous-admin').read_bytes(), 'admin drop-in drift')
    m.dropin(True)
    marker = ('WorkingDirectory=' + str(PREVIOUS) + '\n').encode()
    replacement = ('WorkingDirectory=' + str(target) + '\n').encode()
    for key, path in UNITS.items():
        old, new = (save / key).read_bytes(), (save / ('next-' + key)).read_bytes()
        # WEB's writable cache and JOB's file condition are release-relative too.
        expected = (old.replace(str(PREVIOUS).encode(), str(target).encode()) if key in ('web', 'job')
                    else old.replace(marker, replacement))
        need(old.count(marker) == 1 and expected == new, 'unexpected unit edit ' + key)
        need(path.is_file() and not path.is_symlink() and path.stat().st_uid == 0
             and path.read_bytes() == (new if active else old), 'unit drift ' + key)


def backup(save):
    dump = Path(tempfile.mkdtemp(prefix='database.', dir=save)) / 'unda.dump'
    with dump.open('xb') as fp:
        r.app('pg_dump', '-Fc', '--lock-wait-timeout=10s', '-d', 'unda', out=fp, timeout=300)
    contents = r.run('pg_restore', '-l', dump)
    for table in (b'schema_migrations', b'social_publishing_accounts', b'social_provider_account_bindings',
                  b'meta_trial_attempts', b'meta_trial_selections'):
        need(b'TABLE DATA public ' + table + b' ' in contents, 'incomplete backup')
    r.run('pg_restore', '-f', '/dev/null', dump, timeout=300)
    out('PATCH_BACKUP_OK', save.name)


def activate(save, folder, forward):
    prefix = 'next-' if forward else ''
    for key, path in m.WORKERS.items():
        r.install((save / (prefix + key)).read_bytes(), path, path)
    # graphite.restart changes only WEB + JOB and performs systemd daemon-reload.
    g.restart(save, folder, forward)
    m.resume()


def switch(save, head, target, files, forward):
    old, new = (PREVIOUS, target) if forward else (target, PREVIOUS)
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        m.pause()
        g.ready()
        r.services(old)
        checkpoint(save, head, target, files, not forward)
        try:
            activate(save, new, forward)
            m.health(head, new, True)
            checkpoint(save, head, target, files, forward)
        except BaseException:
            out('PATCH_RECOVERING', old.name)
            m.pause()
            activate(save, old, not forward)
            m.health(head, old, True)
            checkpoint(save, head, target, files, not forward)
            out('PATCH_RECOVERED', old.name)
            raise
    finally:
        try:
            m.resume()
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)


def diagnostics():
    totals = r.sql("""BEGIN READ ONLY;
        SELECT count(*),count(consumed_at),(SELECT count(*) FROM meta_trial_selections WHERE expires_at>now())
        FROM meta_trial_attempts WHERE created_at>now()-interval '1 hour'; COMMIT;""")
    need(re.fullmatch(r'[0-9]+\|[0-9]+\|[0-9]+', totals), 'trial counters')
    out('META_ATTEMPTS_CONSUMED_ACTIVE', totals)
    # journalctl runs with stdout AND stderr captured. Never decode rejected bytes.
    try:
        data = r.run('journalctl', '--no-pager', '-u', r.WEB.name, '--since=-20min',
                     '--grep=^UNDA_META_TRIAL [a-z_ ]{1,85}$', '-n', '6', '-o', 'cat')
    except RuntimeError:
        return
    for line in data.split(b'\n')[-7:]:
        if re.fullmatch(rb'UNDA_META_TRIAL [a-z_ ]{1,85}', line):
            out(line.decode('ascii'))


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback'), 'mode')
    r.probe = m.probe
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    files = manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-meta-patch-' + target.name)
    current = r.working(r.WEB)
    out('PATCH', current.name, '->', target.name)
    need(current in (PREVIOUS, target) and target != PREVIOUS, 'live version changed')
    if current == target:
        checkpoint(save, head, target, files, True)
        if mode == 'rollback':
            switch(save, head, target, files, False)
            out('PATCH_ROLLED_BACK', PREVIOUS.name)
            return
        m.health(head, target, True)
        out('PATCH_VERIFIED', target.name)
        if mode == 'verify':
            diagnostics()
        return
    need(mode not in ('verify', 'rollback'), 'inactive patch')
    r.services(current)
    m.dropin(True)
    m.environment(head, True)
    z.enabled(current)
    need(m.migrated() and r.SITE.read_bytes() == (current / r.CONF).read_bytes(), 'baseline drift')
    need(all(r.working(unit) == current for unit in m.WORKERS.values()), 'service path')
    v.check_sources(current, files)
    if mode == 'check':
        out('PATCH_PREFLIGHT_OK')
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = m.TESTS
        r.stage(current, target, save, head, files, app_only=True)
        m.snapshot_workers(save, target)
    checkpoint(save, head, target, files, False)
    if mode == 'prepare':
        out('PATCH_PREPARED', target.name)
        return
    g.ready()
    backup(save)
    r.data_check(target, save)
    m.environment(head, True)
    v.check_sources(current, files)
    switch(save, head, target, files, True)
    out('PATCH_LIVE', target.name)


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
        out('PATCH_STOP', str(e)[:160] if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
