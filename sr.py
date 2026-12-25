"""Owner Story reporting patch. No proxy, schema, token or Facebook write."""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import socket
import sys

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('story_release', here.with_name('st.py'))
st = importlib.util.module_from_spec(spec)
spec.loader.exec_module(st)
y, x, h, p, b, m, r, need = st.y, st.x, st.h, st.p, st.b, st.m, st.r, st.need
BASE = '2063964d22060e156cd74efdec37b80778c070a1'
OLD = r.ROOT / BASE[:12]
FILES = {'src/infrastructure/meta/facebook.ts', 'src/infrastructure/web/facebook-flow.ts',
         'src/infrastructure/web/facebook-view.ts', *p.TESTS}


def out(*args):
    p.out('STORY_REPORT', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    need(changed == FILES | {'sr', 'sr.py'}, 'patch manifest')
    for name in changed | st.TOOLS | y.TOOLS | p.DEPLOY | p.HELPERS:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '), 'mode ' + name)


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-story-report-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active version')
    out(active.name, '->', target.name)
    p.timers(active)
    need(st.migrated(), 'missing Story schema')
    if active == OLD:
        h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / st.BASE[:12]
        h.check(r.BACKUPS / ('unda-story-' + OLD.name), BASE, OLD, sorted(st.FILES), True)
    p.s.BASE = BASE
    y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = OLD
    y.TOOLS = y.TOOLS | st.TOOLS | {'sr', 'sr.py'}
    y.FILES, y.out = FILES, out
    if active == target:
        y.check(save, head, target, True)
        if mode == 'rollback':
            return y.switch(save, head, target, False)
        x.probes(True)
        out('VERIFIED', target.name)
        return
    need(mode not in ('rollback', 'verify'), 'inactive release')
    p.v.check_sources(OLD, sorted(FILES))
    # Compare the public content ID with Business Suite before shipping.
    receipt = r.sql("""SELECT split_part(p.post_id,'_',2) FROM facebook_posts p
        JOIN facebook_spaces s ON s.space=p.space AND s.page=p.page
        WHERE p.photo_story AND p.status='published' AND s.owner_id IS NOT NULL
          AND p.published_at>clock_timestamp()-interval '24 hours' AND lower(s.page->>'name')='unda'
        ORDER BY p.published_at DESC LIMIT 1;""")
    need(not receipt or re.fullmatch(r'[1-9][0-9]{0,31}', receipt), 'receipt')
    out('LAST_PUBLIC_STORY', receipt or 'NONE')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = p.TESTS
        r.stage(OLD, target, save, head, sorted(FILES), app_only=True)
        m.snapshot_workers(save, target)
    y.check(save, head, target, False)
    out('PREPARED', target.name)
    if mode == 'ship':
        y.switch(save, head, target, True)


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
