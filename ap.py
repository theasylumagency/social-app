"""UNDA Instagram pilot. Run bash ap check|p|s|v|e|disable|rollback.

Prepare builds privately. Ship requires that build, backs up the DB and
switches the app with the timer absent. Only enable installs the timer,
with no outstanding publication authorizations. The user's publishing mode
is never changed here. Rollback preserves 0053, 0054, drafts and provider receipts.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import resource
import signal
import socket
import sys
import tempfile
import time

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('instagram_transfer', HERE.with_name('iv.py'))
iv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(iv)
im = iv.im
rf, rr, y, x, h, p, b, m, r, need = im.rf, im.rr, im.y, im.x, im.h, im.p, im.b, im.m, im.r, im.need
BASE = rf.BASE = p.s.BASE = iv.BASE
OLD = rf.OLD = y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
PARENT = '36c2152f59123559765f33edbbd541d091c30878'
TOOLS = {'ap', 'ap.py'}
PRIOR = y.TOOLS | rr.st.TOOLS | rr.TOOLS | rf.TOOLS | im.TOOLS | {'iv', 'iv.py'}
MIGRATIONS = ['0053_instagram_autopilot.sql', '0054_post_approval.sql']
SQL = ['db/migrations/' + name for name in MIGRATIONS]
WRAPPER = 'scripts/autopilot-env.py'
WORKER = 'scripts/instagram-autopilot.mts'
REQUIRED = {
    *SQL, WRAPPER, WORKER,
    'src/app/_server/facebook.ts', 'src/app/cabinet/page.tsx',
    'src/infrastructure/web/channel-flow.ts', 'src/infrastructure/web/channel-view.ts',
    'src/infrastructure/web/autopilot-view.ts', 'src/application/publishing/autopilot-policy.ts',
    'src/infrastructure/postgres/autopilot-source.ts', 'src/infrastructure/postgres/autopilot-store.ts',
    'src/infrastructure/postgres/channel-store.ts', 'src/worker/instagram-autopilot.ts',
    'tests/autopilot-view.test.mts', 'tests/autopilot-policy.test.mts',
    'tests/autopilot.integration.test.mts',
}
ALLOWED = REQUIRED | {'tests/channel-flow.integration.test.mts', 'src/infrastructure/web/channel-actions.ts', 'tests/channel-actions.test.mts',
                      'tests/autopilot-source.integration.test.mts'}
SERVICE = r.WEB.with_name('unda-instagram-autopilot.service')
TIMER = SERVICE.with_suffix('.timer')
EXEC = ['/usr/bin/python3', '-I', '-B', WRAPPER]


def out(*args):
    p.out('AUTOPILOT', *args)


def changes(start, end):
    return set(r.git('diff', '--no-renames', '--name-only', '-z', start, end).decode().split('\0')) - {''}


def manifest(head):
    need(r.git('rev-parse', PARENT + '^').decode().strip() == BASE
         and changes(BASE, PARENT) == {'iv', 'iv.py'}, 'unexpected transfer patch')
    r.git('merge-base', '--is-ancestor', PARENT, head)
    changed = changes(PARENT, head)
    files = changed - TOOLS - {'docs/instagram-autopilot.md'}
    need(TOOLS <= changed and REQUIRED <= files <= ALLOWED, 'autopilot manifest')
    for name in changed | p.HELPERS | p.DEPLOY | PRIOR:
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in files:
        need(name not in r.HOST_OWNED and r.git('--literal-pathspecs', 'ls-tree', head, '--', name)
             .startswith(b'100644 blob '), 'source mode ' + name)
    return sorted(files)


def migrated():
    need(im.migrated(), 'missing channel schema')
    names = r.sql("""SELECT name FROM schema_migrations
        WHERE name LIKE '0053%' OR name LIKE '0054%' ORDER BY name;""").splitlines()
    # A prior staging run may already have installed the first additive migration.
    need(names == MIGRATIONS[:len(names)], 'conflicting or out-of-order migrations 0053/0054')
    count = r.sql("""SELECT count(*) FROM pg_tables WHERE schemaname='public'
        AND tablename IN ('ig_autopilot','ig_autopilot_items');""")
    need(count == ('2' if names else '0'), 'partial autopilot schema')
    if names:
        need(r.sql("""SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled IN ('O','A')
              AND ((tgname='stop_ig_preparation' AND tgrelid='public.ig_autopilot_items'::regclass)
                OR (tgname='stop_ig_delegation' AND tgrelid='public.ig_trial_connections'::regclass));""")
             == '2', 'missing autopilot cancellation triggers')
        r.sql("""BEGIN READ ONLY;
            SELECT owner_id,brand_id,mode,heartbeat_at,email FROM ig_autopilot LIMIT 0;
            SELECT id,owner_id,brand_id,state,recheck_requested FROM ig_autopilot_items LIMIT 0;
            COMMIT;""")
        shape = r.sql("""SELECT count(*),count(*) FILTER (WHERE
            (attname='awaiting_approval' AND attnotnull AND atttypid='boolean'::regtype)
            OR (attname='owner_approved_version' AND atttypid='text'::regtype)
            OR (attname='owner_approved_at' AND atttypid='timestamptz'::regtype)),
            (SELECT count(*) FROM pg_constraint WHERE conrelid='public.ig_autopilot_items'::regclass
             AND conname='ig_single_post_decision' AND contype='c' AND convalidated)
          FROM pg_attribute WHERE attrelid='public.ig_autopilot_items'::regclass AND NOT attisdropped
            AND attname IN ('awaiting_approval','owner_approved_version','owner_approved_at');""")
        need(shape == ('3|3|1' if names == MIGRATIONS else '0|0|0'), 'partial post approval schema')
    return len(names)


def migrate(save, target, head):
    applied = migrated()
    im.backup(save, True)
    if applied < len(MIGRATIONS):
        statements = ["BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';",
                      'LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;']
        for name, path in zip(MIGRATIONS[applied:], SQL[applied:]):
            body = r.blob(head, path)
            need((target / path).read_bytes() == body, 'migration drift')
            statements.extend([body.decode(), "INSERT INTO schema_migrations(name) VALUES ('" + name + "');"])
        statements.append('COMMIT;')
        r.sql('\n'.join(statements), timeout=180)
    need(migrated() == len(MIGRATIONS), 'migration ledger')
    out('SCHEMA_OK', '0053', '0054')


def manual(applied=len(MIGRATIONS)):
    pending = ' OR awaiting_approval' if applied == len(MIGRATIONS) else ''
    need(r.sql(f"""SELECT
        (SELECT count(*) FROM ig_autopilot WHERE mode IS DISTINCT FROM 'manual'),
        (SELECT count(*) FROM ig_autopilot_items
          WHERE state IN ('review','queued','sending') OR recheck_requested{pending});""") == '0|0',
         'return to manual mode and resolve pending approvals and sends first')


def units(target):
    return {SERVICE: f"""[Unit]
Description=UNDA Instagram pilot tick
After=unda-accounts.service postgresql.service network-online.target

[Service]
Type=oneshot
User=unda
Group=unda
WorkingDirectory={target}
ExecStart={' '.join(EXEC)}
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
CapabilityBoundingSet=
LimitCORE=0
UMask=0077
TimeoutStartSec=180
""".encode(), TIMER: f"""[Unit]
Description=Run the UNDA Instagram pilot once a minute

[Timer]
Unit={SERVICE.name}
OnActiveSec=2s
OnUnitActiveSec=60s
AccuracySec=1s
Persistent=no

[Install]
WantedBy=timers.target
""".encode()}


def installed(target):
    m.secure_dir(SERVICE.parent)
    paths = units(target)
    if not any(os.path.lexists(path) for path in paths):
        # A filtered list-unit-files can exit 1 when no units match.
        entries = r.run('systemctl', 'list-unit-files', '--no-legend', '--no-pager').decode().splitlines()
        names = {line.split()[0] for line in entries if line.strip()}
        need(not {SERVICE.name, TIMER.name} & names, 'unit name already in use')
        return False
    for path, body in paths.items():
        st = path.lstat()
        need(path.is_file() and path.resolve() == path and st.st_uid == st.st_gid == 0
             and st.st_nlink == 1 and not st.st_mode & 0o022 and path.read_bytes() == body,
             'unexpected unit ' + path.name)
        need(r.show(path.name, 'FragmentPath') == str(path) and not r.show(path.name, 'DropInPaths')
             and r.show(path.name, 'LoadState') == 'loaded', 'unit override ' + path.name)
    need(r.working(SERVICE) == target, 'worker path')
    return True


def check_worker(target):
    # No Internet access for the deployment probe. Peer auth uses a Unix
    # socket, and the wrapper sets PostgreSQL read-only mode for --check.
    r.run('systemd-run', '--quiet', '--wait', '--pipe', '--collect', '--uid=unda', '--gid=unda',
          '--working-directory=' + str(target), '-p', 'RestrictAddressFamilies=AF_UNIX',
          '-p', 'ProtectSystem=strict', '-p', 'PrivateTmp=yes', '-p', 'NoNewPrivileges=yes',
          '-p', 'LimitCORE=0', '-p', 'RuntimeMaxSec=45', *EXEC, '--check')
    out('WORKER_CHECK_OK')


def healthy():
    return r.sql("""SELECT count(*) FROM ig_autopilot a
        JOIN ig_trial_connections i USING(owner_id,brand_id)
        WHERE i.account->>'id'='17841449780554151'
          AND a.heartbeat_at > clock_timestamp()-interval '120 seconds';""") == '1'


def verify_timer(target):
    if installed(target):
        need(r.show(TIMER.name, 'ActiveState') == 'active' and r.show(TIMER.name, 'UnitFileState') == 'enabled'
             and r.show(SERVICE.name, 'Result') == 'success' and healthy(), 'worker not healthy')
        out('TIMER_ENABLED', 'HEARTBEAT_OK')
    else:
        out('TIMER_ABSENT')


def remove(target):
    # Stop scheduling, never terminate an in-flight provider request.
    if installed(target):
        r.run('systemctl', 'disable', '--now', TIMER.name)
        need(r.show(TIMER.name, 'ActiveState') == 'inactive', 'timer still active')
        for _ in range(200):
            if r.show(SERVICE.name, 'ActiveState') in ('inactive', 'failed'):
                break
            time.sleep(1)
        else:
            raise RuntimeError('worker still running, retry disable')
        need(installed(target), 'unit drift during stop')
        for path in (TIMER, SERVICE):
            path.unlink()
        r.run('systemctl', 'daemon-reload')
    need(not installed(target), 'unexpected timer')
    # Invalidate readiness immediately, even if the last tick just completed.
    r.sql("""UPDATE ig_autopilot a SET heartbeat_at=NULL FROM ig_trial_connections i
        WHERE a.owner_id=i.owner_id AND a.brand_id=i.brand_id AND i.account->>'id'='17841449780554151'
          AND a.heartbeat_at IS NOT NULL;""")
    out('TIMER_ABSENT')


def enable(target):
    if installed(target):
        return verify_timer(target)
    manual()
    iv.idle()
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    created = []
    try:
        try:
            for path, body in units(target).items():
                with tempfile.NamedTemporaryFile(dir=path.parent) as temp:
                    temp.write(body)
                    temp.flush()
                    os.fchmod(temp.fileno(), 0o644)
                    os.fsync(temp.fileno())
                    os.link(temp.name, path)
                    created.append(path)
            r.run('systemctl', 'daemon-reload')
            need(installed(target), 'missing timer')
            manual()
            r.run('systemctl', 'enable', '--now', TIMER.name)
            for _ in range(45):
                if r.show(SERVICE.name, 'ActiveState') == 'failed':
                    break
                if healthy() and r.show(SERVICE.name, 'ActiveState') == 'inactive':
                    verify_timer(target)
                    out('READY_FOR_OPT_IN')
                    return
                time.sleep(1)
            raise RuntimeError('worker startup failed')
        except BaseException:
            if len(created) == 2 and r.show(TIMER.name, 'FragmentPath') == str(TIMER):
                remove(target)
            else:
                for path in reversed(created):
                    need(path.read_bytes() == units(target)[path], 'unit changed')
                    path.unlink()
                r.run('systemctl', 'daemon-reload')
            raise
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)


def verify_app(target):
    iv.ROOT = target
    iv.verify(True)
    p.timers(target)
    x.probes(True)
    check_worker(target)


def main(mode):
    mode = {'p': 'prepare', 's': 'ship', 'v': 'verify', 'e': 'enable'}.get(mode, mode)
    need(mode in ('check', 'prepare', 'ship', 'verify', 'enable', 'disable', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    files = manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-autopilot-' + target.name)
    active = r.working(r.WEB)
    need(active in (OLD, target) and target != OLD, 'active release changed')
    if mode == 'disable':
        need(active == target, 'inactive patch')
        return remove(target)
    baseline = r.BACKUPS / ('unda-channels-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    out(active.name, '->', target.name, len(files), 'files')
    y.TOOLS, y.FILES = PRIOR | TOOLS, set(files)
    y.out = rf.out = out
    iv.ROOT = active
    iv.verify(True, mode != 'rollback')
    p.timers(active)
    applied = migrated()
    r.validate(OLD)
    p.v.check_sources(OLD, files)
    for name in (WRAPPER, WORKER, *SQL):
        need(not os.path.lexists(OLD / name), 'baseline conflict ' + name)
    for name in {*p.TESTS, 'scripts/reel-worker.mts'}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    if active == target:
        need(applied == len(MIGRATIONS), 'autopilot or approval schema missing')
        y.check(save, head, target, True)
        if mode == 'rollback':
            manual()
            iv.idle()
            remove(target)
            manual()
            im.switch(save, head, target, False)
            iv.ROOT = OLD
            iv.verify(True, False)
            return
        need(mode in ('check', 'verify', 'enable'), 'already active')
        x.probes(True)
        check_worker(target)
        if mode == 'enable':
            return enable(target)
        verify_timer(target)
        out('VERIFIED', target.name)
        return
    need(mode in ('check', 'prepare', 'ship'), 'inactive patch')
    need(not installed(target), 'worker installed before release')
    if applied:
        manual(applied)
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(mode == 'prepare', 'prepare first')
        need(not os.path.lexists(target), 'missing checkpoint')
        # Only unit tests run here. Integration fixtures use a private DB off-host.
        r.TESTS = sorted(set(p.TESTS) | {name for name in files
            if name.endswith('.test.mts') and not name.endswith('.integration.test.mts')})
        r.stage(OLD, target, save, head, files, app_only=True)
        m.snapshot_workers(save, target)
    y.check(save, head, target, False)
    need((target / 'scripts/reel-worker.mts').read_bytes() == r.blob(BASE, 'scripts/reel-worker.mts'),
         'Reel worker drift')
    out('PREPARED', target.name)
    if mode == 'ship':
        iv.idle()
        migrate(save, target, head)
        p.v.check_sources(OLD, files)
        manual()
        need(not installed(target), 'worker appeared')
        im.switch(save, head, target, True)
        try:
            verify_app(target)
            verify_timer(target)
        except BaseException:
            out('RECOVERING', OLD.name)
            im.switch(save, head, target, False)
            raise
        out('SHIPPED', target.name, 'MANUAL_ONLY')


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
        out('STOP', str(exc)[:140] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
