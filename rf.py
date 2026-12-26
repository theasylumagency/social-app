"""Reel application-only patch. bash rf p|s|v|rollback. Preserve media,
ledger, access, keys, proxy and systemd settings except the release directory.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import signal
import socket
import sys
import time

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('reels_release', here.with_name('rr.py'))
rr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rr)
y, x, h, p, b, m, r, need = rr.y, rr.x, rr.h, rr.p, rr.b, rr.m, rr.r, rr.need
BASE = p.s.BASE = 'b69d144aaaa543ed26d6a6e45927ccf8c2262b80'
OLD = y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
UNIT = rr.UNIT
TOOLS = {'rf', 'rf.py'}
ALLOWED = {
    'src/blueprints/social/reels/index.ts', 'src/app/cabinet/reel-director.tsx',
    'src/infrastructure/omni/observe.ts', 'src/worker/reels.ts',
    'tests/reel-direction.test.mts', 'tests/reels.integration.test.mts',
    'tests/omni-observe.test.mts', 'tests/reel-ui.test.mts',
}
TESTS = [*p.TESTS, 'tests/reel-direction.test.mts', 'tests/omni-provider.test.mts',
         'tests/omni-observe.test.mts']


def out(*args):
    p.out('REEL_PATCH', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    files = changed - TOOLS - {'docs/reel-director.md'}
    need(TOOLS <= changed and files <= ALLOWED and any(f.startswith('src/') for f in files), 'patch manifest')
    for name in changed | p.HELPERS | p.DEPLOY | y.TOOLS | rr.st.TOOLS | rr.TOOLS:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in files:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '),
             'source mode ' + name)
    return sorted(files)


def unit_file(folder):
    need(UNIT.resolve() == UNIT and UNIT.is_file() and UNIT.stat().st_uid == 0
         and UNIT.stat().st_nlink == 1 and not UNIT.stat().st_mode & 0o022
         and UNIT.read_bytes() == rr.service(folder), 'worker unit drift')


def worker(folder):
    unit_file(folder)
    need(r.show(UNIT.name, 'FragmentPath') == str(UNIT) and r.working(UNIT) == folder
         and r.show(UNIT.name, 'UnitFileState') == 'enabled', 'worker configuration')
    need(rr.alive(), 'worker unavailable')


def idle():
    need(r.sql("""SELECT count(*) FROM reel_jobs WHERE state IN ('queued','directing','render','rendering')
        OR inspection IN ('queued','running');""") == '0', 'reel job pending')


def stop():
    idle()
    r.run('systemctl', 'stop', UNIT.name, timeout=965)
    need(r.show(UNIT.name, 'ActiveState') == 'inactive', 'worker did not stop')


def start(folder, prior, desired):
    # Atomically replace the exact checked unit, keeping its mode, uid and gid.
    need(UNIT.read_bytes() in (prior, desired), 'worker changed')
    if UNIT.read_bytes() != desired:
        r.install(desired, UNIT, UNIT)
    r.run('systemctl', 'daemon-reload')
    need(r.working(UNIT) == folder, 'worker path')
    r.run('systemctl', 'start', UNIT.name)
    for _ in range(20):
        if rr.alive():
            break
        time.sleep(1)
    worker(folder)


def switch(save, head, target, forward):
    old, new = (OLD, target) if forward else (target, OLD)
    worker(old)
    before, after = rr.service(old), rr.service(new)
    marker = ('WorkingDirectory=' + str(old) + '\n').encode()
    need(before.count(marker) == 1 and before.replace(
        marker, ('WorkingDirectory=' + str(new) + '\n').encode()) == after, 'worker diff')
    p.g.ready()
    idle()
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        try:
            stop()
            # A graceful stop removes the heartbeat, so the web gate now
            # refuses new paid submissions. Check again for a racing job.
            need(r.sql('SELECT count(*) FROM reel_worker;') == '0', 'worker still available')
            idle()
            y.switch(save, head, target, forward)
            idle()
            unit_file(old)
            start(new, before, after)
        except BaseException:
            out('RECOVERING_WORKER', old.name)
            if UNIT.read_bytes() == after:
                stop()
            if r.working(r.WEB) == new:
                y.switch(save, head, target, not forward)
            need(r.working(r.WEB) == old, 'web recovery incomplete')
            start(old, after, before)
            out('RESTORED', old.name)
            raise
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    out('VERIFIED', new.name)


def main(mode):
    mode = {'p': 'prepare', 's': 'ship', 'v': 'verify'}.get(mode, mode)
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    files = manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-reel-patch-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active release changed')
    baseline = r.BACKUPS / ('unda-reels-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    out(active.name, '->', target.name, len(files), 'files')
    y.TOOLS = y.TOOLS | rr.st.TOOLS | rr.TOOLS | TOOLS
    y.FILES, y.out = set(files), out
    p.settings()
    p.timers(active)
    rr.safe_env()
    need(rr.migrated(), 'schema missing')
    worker(active)
    r.validate(OLD)
    p.v.check_sources(OLD, files)
    for name in {*TESTS, 'scripts/reel-worker.mts'}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    if active == target:
        y.check(save, head, target, True)
        if mode == 'rollback':
            return switch(save, head, target, False)
        x.probes(True)
        out('VERIFIED', target.name)
        return
    need(mode not in ('rollback', 'verify'), 'inactive patch')
    r.services(OLD)
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = TESTS
        r.stage(OLD, target, save, head, files, app_only=True)
        m.snapshot_workers(save, target)
    y.check(save, head, target, False)
    need((target / 'scripts/reel-worker.mts').read_bytes() == r.blob(BASE, 'scripts/reel-worker.mts'),
         'worker code drift')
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
