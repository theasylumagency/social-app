"""App-only closed beta patch. bash hf check|prepare|ship|verify|rollback|diag."""
import fcntl, importlib.util, os, re, resource, signal, socket, sys
from pathlib import Path

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('facebook_release', here.with_name('p.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
b, m, r, n, need = p.b, p.m, p.r, p.b.n, p.need
BASE = p.s.BASE = '0d456a2f8a49714be375e4bfd5c757c024626bca'
OLD = n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {'hf', 'hf.py'}
DIAG = {'q', 'facebook-check.py', 'facebook-check.mjs'}
ALLOWED = {'src/infrastructure/web/facebook-flow.ts','tests/facebook-flow.test.mts','src/infrastructure/meta/facebook.ts', 'src/infrastructure/web/facebook-view.ts',
           'tests/facebook-provider.test.mts', 'tests/facebook-view.test.mts'}


def out(*args):
    p.out('FB_PATCH', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    delta = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    if delta & DIAG:
        ref = '415b7178a4ba53141a98c77d5f1d2297c0ab98d5'
        r.git('merge-base', '--is-ancestor', ref, head)
        need(DIAG <= delta and all(r.blob(head, f) == r.blob(ref, f) for f in DIAG), 'diagnostics drift')
    files = delta - TOOLS - DIAG
    need(TOOLS <= delta and files <= ALLOWED and any(f.startswith('src/') for f in files), 'patch manifest')
    for name in TOOLS | p.DEPLOY | p.HELPERS:
        path = here.with_name(name)
        need(path.resolve() == path and path.read_bytes() == r.blob(head, name), 'script drift ' + name)
    for name in files:
        need(r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '), 'source mode')
    return sorted(files)


def check(save, head, target, files, active):
    n.checkpoint(save, head, target, files, active)
    folder = target if active else OLD
    r.services(folder)
    need(all(r.working(unit) == folder for unit in m.WORKERS.values()), 'worker directory')
    need((target / '.next/server/app/api/meta/review/route.js').is_file(), 'review build')
    p.settings()


def owner():
    # Row versions only. No Page ID or credential is read by this script.
    return r.sql("""BEGIN READ ONLY; SELECT xmin::text FROM facebook_spaces
        WHERE owner_id IS NOT NULL AND page IS NOT NULL ORDER BY space; COMMIT;""")


def switch(save, head, target, files, forward):
    old, new = (OLD, target) if forward else (target, OLD)
    p.g.ready()
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        m.pause()
        p.g.ready()
        check(save, head, target, files, not forward)
        need(r.sql("""SELECT count(*) FROM facebook_posts WHERE status='sending'
            AND claimed_at>clock_timestamp()-interval '3 minutes';""") == '0', 'post in progress')
        before = owner()
        try:
            b.restart(save, new, forward)
            check(save, head, target, files, forward)
            p.probe.probes(p.run_probe, need, out, b.account())
            need(before == owner(), 'owner connection changed')
        except BaseException:
            out('RECOVERING', old.name)
            b.restart(save, old, not forward)
            check(save, head, target, files, not forward)
            p.probe.probes(p.run_probe, need, out, b.account(), direct=True)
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
    files = manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-fb-patch-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active version')
    out(active.name, '->', target.name, len(files), 'files')
    p.timers(active)
    need(p.migrated(), 'missing schema')
    if active == target:
        check(save, head, target, files, True)
        if mode == 'rollback':
            return switch(save, head, target, files, False)
        if mode != 'diag':
            p.probe.probes(p.run_probe, need, out, b.account())
            out('VERIFIED', target.name)
        return p.diagnostics()
    need(mode not in ('rollback', 'verify', 'diag'), 'inactive patch')
    p.check(r.BACKUPS / ('unda-facebook-' + OLD.name), BASE, OLD, True)
    p.v.check_sources(OLD, files)
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = p.TESTS
        r.stage(OLD, target, save, head, files, app_only=True)
        m.snapshot_workers(save, target)
    check(save, head, target, files, False)
    out('PREPARED', target.name)
    if mode == 'ship':
        switch(save, head, target, files, True)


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
