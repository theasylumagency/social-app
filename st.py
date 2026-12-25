"""Owner Page photo Story. bash st check|prepare|ship|verify|rollback.
Reuse the beta release checks, restore point and service switch. No proxy
change, Meta request, new permissions, or background publication.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import socket
import sys

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('facebook_status', here.with_name('y.py'))
y = importlib.util.module_from_spec(spec)
spec.loader.exec_module(y)
x, h, p, b, m, r, need = y.x, y.h, y.p, y.b, y.m, y.r, y.need
BASE = 'e3011d4792b9ec42a2938cce628ce4e7c1619b34'
MIGRATION = '0049_facebook_photo_story.sql'
FILES = {
    'src/infrastructure/meta/facebook-types.ts', 'src/infrastructure/meta/facebook.ts',
    'src/infrastructure/web/facebook-flow.ts', 'src/infrastructure/web/facebook-view.ts',
    'src/infrastructure/postgres/facebook-store.ts', 'db/migrations/' + MIGRATION,
    *p.TESTS, 'tests/facebook-store.integration.test.mts',
}
TOOLS = {'st', 'st.py'}


def out(*args):
    p.out('FB_STORY', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    delta = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    need(delta == FILES | TOOLS, 'story manifest')
    for name in delta | y.TOOLS | p.DEPLOY | p.HELPERS:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '), 'mode ' + name)


def migrated():
    need(x.migrated(), 'missing formats schema')
    names = r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0049%';").splitlines()
    need(names in ([], [MIGRATION]), 'conflicting migration 0049')
    fields = r.sql("""SELECT count(*), (SELECT count(*) FROM pg_constraint WHERE convalidated
        AND conrelid='public.facebook_posts'::regclass AND conname='facebook_posts_photo_story_check')
        FROM pg_attribute WHERE attrelid='public.facebook_posts'::regclass AND NOT attisdropped
        AND attname='photo_story' AND attnotnull AND atttypid='boolean'::regtype;""")
    need(fields == ('1|1' if names else '0|0'), 'partial Story schema')
    return bool(names)


def main(mode):
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-story-' + target.name)
    active = r.working(r.WEB)
    built = {r.ROOT / BASE[:12]: BASE, y.OLD: y.BUILT}
    if os.path.lexists(save):
        need(save.is_dir() and save.resolve() == save and save.stat().st_uid == 0
             and not save.stat().st_mode & 0o077, 'checkpoint')
        old = Path((save / 'previous').read_text())
    else:
        old = active
    need(old in built and active in (old, target) and target not in built, 'active version')
    out(active.name, '->', target.name, len(FILES), 'files')
    p.timers(active)
    applied = migrated()
    if active == old:
        if built[old] == BASE:
            y.check(r.BACKUPS / ('unda-fb-status-' + old.name), BASE, old, True)
        else:
            p.check(r.BACKUPS / ('unda-fb-formats-' + old.name), y.BUILT, old, True)
        need(not os.path.lexists(old / 'db/migrations' / MIGRATION), 'migration path already exists')
    # Keep the previous release check above independent of the new checkpoint.
    p.s.BASE = built[old]
    y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = old
    y.TOOLS = y.TOOLS | TOOLS
    y.FILES, y.out = FILES, out
    if active == target:
        need(applied, 'missing Story schema')
        y.check(save, head, target, True)
        if mode == 'rollback':
            need(r.sql("SELECT count(*) FROM facebook_posts WHERE photo_story;") == '0', 'Story records exist')
            return y.switch(save, head, target, False)
        x.probes(True)
        out('VERIFIED', target.name)
        return
    need(mode not in ('rollback', 'verify'), 'inactive Story release')
    p.v.check_sources(old, sorted(FILES))
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = p.TESTS
        r.stage(old, target, save, head, sorted(FILES), app_only=True)
        m.snapshot_workers(save, target)
    y.check(save, head, target, False)
    out('PREPARED', target.name)
    if mode == 'ship':
        p.g.ready()
        r.MIGRATION, r.migrated = MIGRATION, migrated
        r.migrate(target, save)
        need(migrated(), 'migration missing')
        p.v.check_sources(old, sorted(FILES))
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
