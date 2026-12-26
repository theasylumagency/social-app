"""Closed-beta direct channels + editorial history. bash im [check|p|s|v|rollback].

Prepare builds privately. Ship backs up the database and applies 0051 + 0052
atomically before the normal release-directory switch. Rollback switches the
application only, retaining additive tables, history and private media. No
changes to proxy rules, environment, or credentials. No provider operations.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import socket
import sys
import tempfile

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('reel_patch', here.with_name('rf.py'))
rf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rf)
rr, y, x, h, p, b, m, r, need = rf.rr, rf.y, rf.x, rf.h, rf.p, rf.b, rf.m, rf.r, rf.need
BASE = rf.BASE = p.s.BASE = '6e3374de71ad3aede806778f8cfabad3c972c77f'
OLD = rf.OLD = y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
MIGRATIONS = ['0051_editorial_history.sql', '0052_direct_channels.sql']
TOOLS = {'im', 'im.py'}
DOCS = {'docs/direct-channels.md'}
REQUIRED = {
    *('db/migrations/' + name for name in MIGRATIONS),
    'src/app/_server/facebook.ts',
    'src/app/api/meta/media/[key]/route.ts',
    'src/app/cabinet/editorial-history.tsx',
    'src/app/cabinet/page.tsx',
    'src/app/workspace/connections-client.tsx',
    'tests/cabinet-connections.test.mts',
    'src/infrastructure/meta/facebook-reel.ts',
    'src/infrastructure/meta/facebook-types.ts',
    'src/infrastructure/meta/instagram.ts',
    'src/infrastructure/meta/pilot.ts',
    'src/infrastructure/postgres/channel-store.ts',
    'src/infrastructure/postgres/editorial-history.ts',
    'src/infrastructure/web/channel-actions.ts',
    'src/infrastructure/web/channel-flow.ts',
    'src/infrastructure/web/channel-view.ts',
    'src/infrastructure/web/facebook-flow.ts',
    'src/infrastructure/web/facebook-view.ts',
    'src/lib/billing/workspace.ts',
    'tests/channel-actions.test.mts',
    'tests/channel-store.integration.test.mts',
    'tests/channel-view.test.mts',
    'tests/editorial-history.integration.test.mts',
    'tests/facebook-flow.test.mts',
    'tests/facebook-reel.test.mts',
    'tests/instagram.test.mts',
    'tests/meta-pilot.test.mts',
}
ALLOWED = REQUIRED | {
    'src/infrastructure/meta/channel-config.ts',
    'tests/channel-flow.test.mts',
    'tests/channel-flow.integration.test.mts',
}


def out(*args):
    p.out('CHANNELS', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    files = changed - TOOLS - DOCS
    need(TOOLS <= changed and REQUIRED <= files <= ALLOWED, 'channel manifest')
    for name in changed | p.HELPERS | p.DEPLOY | y.TOOLS | rr.st.TOOLS | rr.TOOLS | rf.TOOLS:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in files:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '),
             'source mode ' + name)
    return sorted(files)


def migrated():
    need(rr.migrated(), 'missing Reel schema')
    names = r.sql("""SELECT name FROM schema_migrations
        WHERE name LIKE '0051%' OR name LIKE '0052%' ORDER BY name;""").splitlines()
    need(names in ([], MIGRATIONS), 'partial or conflicting migration')
    shape = r.sql("""SELECT
        (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN
          ('editorial_revisions','ig_trial_attempts','ig_trial_connections',
           'direct_channel_jobs','direct_channel_files','direct_channel_measures')),
        (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled IN ('O','A') AND
          ((tgname='editorial_note_history' AND tgrelid='public.brand_work_notes'::regclass)
           OR (tgname='editorial_reel_history' AND tgrelid='public.reel_jobs'::regclass))),
        (SELECT count(*) FROM pg_index WHERE indisvalid AND indisunique AND
          indexrelid=to_regclass('public.direct_channel_once'));""")
    need(shape == ('6|2|1' if names else '0|0|0'), 'incomplete channel schema')
    if names:
        r.sql("""BEGIN READ ONLY;
            SELECT owner_id,brand_id,reel_id,kind,period,before_state,after_state,reason,saved_at
                FROM editorial_revisions LIMIT 0;
            SELECT owner_id,brand_id,session_id,state_hash,page_id,created_at FROM ig_trial_attempts LIMIT 0;
            SELECT owner_id,brand_id,page_id,account,iv,ciphertext,tag FROM ig_trial_connections LIMIT 0;
            SELECT id,owner_id,brand_id,channel,destination_id,label,kind,caption,source_reel,fingerprint,
                state,approved_at,container_id,media_id,permalink,results,measured_at FROM direct_channel_jobs LIMIT 0;
            SELECT job_id,slot,image,link_key,child_id FROM direct_channel_files LIMIT 0;
            SELECT job_id,measured_at,results FROM direct_channel_measures LIMIT 0;
            COMMIT;""")
    return bool(names)


def backup(save, applied):
    dump = Path(tempfile.mkdtemp(prefix='database.', dir=save)) / 'unda.dump'
    with dump.open('xb') as target:
        r.app('pg_dump', '-Fc', '--lock-wait-timeout=10s', '-d', 'unda', out=target, timeout=300)
        target.flush()
        os.fsync(target.fileno())
    catalog = r.run('pg_restore', '-l', dump)
    tables = ['schema_migrations', 'auth_user', 'brands', 'brand_work_notes', 'reel_jobs', 'reel_movies',
              'facebook_spaces', 'facebook_posts', 'facebook_card_media']
    if applied:
        tables += ['editorial_revisions', 'ig_trial_attempts', 'ig_trial_connections',
                   'direct_channel_jobs', 'direct_channel_files', 'direct_channel_measures']
    for name in tables:
        need(('TABLE DATA public ' + name + ' ').encode() in catalog, 'incomplete backup')
    r.run('pg_restore', '-f', '/dev/null', dump, timeout=300)
    out('BACKUP_OK', save.name, dump.stat().st_size)


def migrate(target, save, head):
    applied = migrated()
    backup(save, applied)
    if not applied:
        statements = ["BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';",
                      'LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;']
        for name in MIGRATIONS:
            path = 'db/migrations/' + name
            body = r.blob(head, path)
            need((target / path).read_bytes() == body, 'migration drift')
            statements.extend([body.decode(), "INSERT INTO schema_migrations(name) VALUES ('" + name + "');"])
        statements.append('COMMIT;')
        r.sql('\n'.join(statements), timeout=300)
    need(migrated(), 'migration ledger')
    out('SCHEMA_OK', '0051', '0052')


def switch(save, head, target, forward):
    # Never interrupt an in-flight write or hide a pending provider receipt on
    # rollback. The previous release understands 0050 and ignores the new tables.
    need(r.sql("""SELECT count(*) FROM direct_channel_jobs
        WHERE state IN ('preparing','publishing','processing','waiting');""") == '0', 'channel job pending')
    rf.switch(save, head, target, forward)


def main(mode):
    mode = {'p': 'prepare', 's': 'ship', 'v': 'verify'}.get(mode, mode)
    need(mode in ('check', 'prepare', 'ship', 'verify', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    files = manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-channels-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active release changed')
    baseline = r.BACKUPS / ('unda-reel-patch-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    out(active.name, '->', target.name, len(files), 'files')
    y.TOOLS = y.TOOLS | rr.st.TOOLS | rr.TOOLS | rf.TOOLS | TOOLS
    y.FILES, y.out, rf.out = set(files), out, out
    p.settings()
    p.timers(active)
    rr.safe_env()
    applied = migrated()
    rf.worker(active)
    r.validate(OLD)
    p.v.check_sources(OLD, files)
    for name in MIGRATIONS:
        need(not os.path.lexists(OLD / 'db/migrations' / name), 'baseline migration conflict')
    for name in {*p.TESTS, 'scripts/reel-worker.mts'}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    if active == target:
        need(applied, 'schema missing')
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
        # No integration suite runs against the production database.
        r.TESTS = sorted(set(p.TESTS) | {name for name in files
            if name.endswith('.test.mts') and not name.endswith('.integration.test.mts')})
        r.stage(OLD, target, save, head, files, app_only=True)
        m.snapshot_workers(save, target)
    y.check(save, head, target, False)
    need((target / 'scripts/reel-worker.mts').read_bytes() == r.blob(BASE, 'scripts/reel-worker.mts'),
         'worker code drift')
    out('PREPARED', target.name)
    if mode == 'ship':
        p.g.ready()
        rf.idle()
        migrate(target, save, head)
        p.v.check_sources(OLD, files)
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
