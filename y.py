"""Application-only Facebook status patch on 14ef87f36fda.

bash y check|prepare|ship|verify|diag|rollback. No migration, Nginx reload,
or Facebook write. t and track.mts are separate, never staged or executed.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import signal
import socket
import sys

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('facebook_formats', here.with_name('x.py'))
x = importlib.util.module_from_spec(spec)
spec.loader.exec_module(x)
h, p, b, m, r, need = x.h, x.p, x.b, x.m, x.r, x.need
BASE = '19c9206a28297e6014ec9720aebe7bed43d614e9'
BUILT = p.s.BASE = '14ef87f36fda21e0263358f03a05cb4ef9d3cad8'
# Keep x.OLD and p.PREVIOUS intact for the original x checkpoint. The
# app-only checkpoint and worker snapshot use h.OLD, n.PREVIOUS and m.PREVIOUS.
OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BUILT[:12]
FILES = {
    'src/infrastructure/meta/facebook-types.ts', 'src/infrastructure/postgres/facebook-store.ts',
    'src/infrastructure/web/facebook-flow.ts',
    'tests/facebook-flow.test.mts', 'tests/facebook-store.integration.test.mts',
}
TOOLS = {'y', 'y.py'}
SEPARATE = {'t', 'track.mts'}


def out(*args):
    p.out('FB_STATUS', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BUILT, BASE)
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    need(changed - SEPARATE == FILES | TOOLS, 'patch manifest')
    for name in changed | p.HELPERS | p.DEPLOY:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES:
        need(name not in r.HOST_OWNED and r.blob(BASE, name) == r.blob(BUILT, name)
             and r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '),
             'source baseline or mode ' + name)


def check(save, head, target, active):
    h.check(save, head, target, sorted(FILES), active)
    need((target / '.next/server/app/api/meta/media/[key]/route.js').is_file(), 'media build')
    need(not any(os.path.lexists(target / name) for name in TOOLS | SEPARATE), 'unexpected deployed helper')


def switch(save, head, target, forward):
    old, new = (OLD, target) if forward else (target, OLD)
    p.g.ready()
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        m.pause()
        p.g.ready()
        check(save, head, target, not forward)
        # A scheduled receipt is already accepted by Meta. Only in-flight
        # publishing blocks the restart. Status refreshes may update the post.
        need(r.sql("""SELECT count(*) FROM facebook_posts WHERE status='sending'
            AND claimed_at>clock_timestamp()-interval '3 minutes';""") == '0', 'post in progress')
        before = h.owner()
        try:
            b.restart(save, new, forward)
            check(save, head, target, forward)
            x.probes(True)
            need(before == h.owner(), 'owner connection changed')
        except BaseException:
            out('RECOVERING', old.name)
            b.restart(save, old, not forward)
            check(save, head, target, not forward)
            x.probes(True, direct=True)
            out('RESTORED', old.name)
            raise
    finally:
        try:
            m.resume()
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    p.timers(new)
    out('LIVE' if forward else 'ROLLED_BACK', new.name)


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback', 'diag'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-fb-status-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active version')
    out(active.name, '->', target.name, len(FILES), 'files')
    p.timers(active)
    need(x.migrated(), 'missing schema')
    if active == target:
        check(save, head, target, True)
        if mode == 'rollback':
            return switch(save, head, target, False)
        if mode != 'diag':
            x.probes(True)
            out('VERIFIED', target.name)
        return x.diagnostics()
    need(mode not in ('rollback', 'verify', 'diag'), 'inactive patch')
    p.check(r.BACKUPS / ('unda-fb-formats-' + OLD.name), BUILT, OLD, True)
    p.v.check_sources(OLD, sorted(FILES))
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = p.TESTS
        r.stage(OLD, target, save, head, sorted(FILES), app_only=True)
        m.snapshot_workers(save, target)
    check(save, head, target, False)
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
