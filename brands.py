"""App-only patch over Manager. Run sudo python3 -I -B brands.py [check|p|s|v|rollback].
Only s and rollback switch the live release. No migration or public site update.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import socket
import sys

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('manager_release', HERE.with_name('ms.py'))
ms = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ms)
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = ms.BASE = rf.BASE = p.s.BASE = 'b7571449333f339225b463aa80ab2767b39aa836'
OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
FILES = {
    'src/app/cabinet/brand/route.ts',
    'src/app/cabinet/brand-slots.tsx',
    'src/app/cabinet/page.tsx',
    'src/app/cabinet/subscription.tsx',
    'src/app/cabinet/manager-seats.tsx',
    'tests/manager-ui.test.mts',
    'tests/cabinet-entry.test.mts',
}
TESTS = sorted({*p.TESTS, 'tests/cabinet-entry.test.mts', 'tests/manager-ui.test.mts', 'tests/manager-entry.test.mts',
                'tests/subscription-pricing.test.mts'})
y.FILES = FILES
y.TOOLS = ms.PRIOR | ms.TOOLS | {'brands.py'}


def out(*args):
    p.out('BRANDS', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    delta = r.git('diff', '--no-renames', '--name-only', '-z', BASE, head)
    need(set(delta.decode().split('\0')) - {''} == FILES | {'brands.py'}, 'release manifest')
    for name in FILES | y.TOOLS | p.HELPERS | p.DEPLOY:
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '),
             'source mode ' + name)


def main(mode):
    need(mode in ('check', 'p', 's', 'v', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-brands-' + target.name)
    active = r.working(r.WEB)
    out(active.name, '->', target.name)
    need(active in (OLD, target) and target != OLD, 'active release changed')
    baseline = r.BACKUPS / ('unda-manager-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    ms.out = y.out = rf.out = out
    previous = ms.settings()
    p.timers(active)
    need(ms.im.migrated() and ms.migrated(), 'missing schema')
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    p.v.check_sources(OLD, sorted(FILES))
    for name in (set(TESTS) - FILES) | {'scripts/reel-worker.mts'}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    if active == target:
        ms.check_stage(save, head, target, True)
        if mode == 'rollback':
            return ms.im.switch(save, head, target, False)
        ms.x.probes(True)
        out('VERIFIED', target.name, 'CABINET_OK BETA_OK WORKERS_OK')
        return
    need(mode not in ('rollback', 'v'), 'inactive patch')
    r.services(OLD)
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = TESTS
        r.stage(OLD, target, save, head, sorted(FILES), app_only=True)
        m.snapshot_workers(save, target)
    ms.check_stage(save, head, target, False)
    out('PREPARED', target.name)
    if mode == 's':
        p.g.ready()
        rf.idle()
        ms.im.backup(save, True)
        p.v.check_sources(OLD, sorted(FILES))
        ms.operator_check(OLD)
        need(ms.settings() == previous, 'configuration changed during build')
        ms.im.switch(save, head, target, True)
        try:
            ms.check_stage(save, head, target, True)
            need(ms.settings() == previous, 'runtime setting drift')
            ms.operator_check(target)
        except BaseException:
            ms.im.switch(save, head, target, False)
            raise
        out('LIVE_OK', target.name, 'BETA_UNCHANGED')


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
