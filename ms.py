"""Ship Manager brand capacity changes to the current closed beta.
bash ms [check|t|p|s|v|d|rollback]. No API keys, provider charges, or access changes.
The disposable cluster never receives production records. Apply the additive
SQL patch only after testing, staging and backing up. On rollback retain
the migration and receipts, and restore the previous app and public site.
"""
import fcntl
import importlib.util
import json
import shutil
import signal
import subprocess
import tempfile
import os
from pathlib import Path
import re
import resource
import socket
import sys

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('channels', here.with_name('im.py'))
im = importlib.util.module_from_spec(spec)
spec.loader.exec_module(im)
rf, rr, y, x, h, p, b, m, r, need = im.rf, im.rr, im.y, im.x, im.h, im.p, im.b, im.m, im.r, im.need
BASE = rf.BASE = p.s.BASE = '445de3bdd00815df62a5d7522706d13278403790'
OLD = rf.OLD = y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {'ms', 'ms.py', 'ms-files'}
MIGRATION = '0053_manager_slots.sql'
SQL_FILE = 'db/migrations/' + MIGRATION
FILES = set()
PUBLIC_ASSETS = {'assets/main.js'}
PUBLIC_CHANGED = set(p.s.PAGES) | PUBLIC_ASSETS
PRIOR = y.TOOLS | rr.st.TOOLS | rr.TOOLS | rf.TOOLS | im.TOOLS | {'x.py', 'hf.py'}
UNIT_FILES = {'tests/pilot-controls.test.mts', 'tests/registration-plans.test.mts',
              'tests/subscription-pricing.test.mts'}
TESTS = set(p.TESTS) | UNIT_FILES
DB_TESTS = {'tests/pilot-annual.integration.test.mts'}


def out(*args):
    p.out('MANAGER', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    for item in r.blob(head, 'ms-files').decode().splitlines():
        name = item.strip()
        if not name or name.startswith('#'):
            continue
        repo = name.startswith('repo:')
        name = name.removeprefix('repo:')
        need(re.fullmatch(r'[a-zA-Z0-9./_()\[\]-]+', name) and Path(name).as_posix() == name
             and not Path(name).is_absolute() and '..' not in Path(name).parts, 'invalid path')
        if repo or name in {'ms-inventory','ms','ms.py','ms-files'}:
            TOOLS.add(name)
        else:
            need(name.startswith(('src/', 'tests/', 'scripts/public/')) or name == SQL_FILE,
                 'out of scope: ' + name)
            FILES.add(name)
    if 'ms-inventory' in changed:
        TOOLS.add('ms-inventory')
    need(changed == FILES | TOOLS, 'manifest diff ' + str(sorted(changed ^ (FILES | TOOLS))))
    need({SQL_FILE, 'src/lib/billing/orders.ts', 'scripts/public/manager.mjs',
          'scripts/public/manager-check.mjs'} <= FILES, 'incomplete release')
    for name in FILES:
        if name.startswith('tests/') and name.endswith('.test.mts'):
            (DB_TESTS if name.endswith('.integration.test.mts') else TESTS).add(name)
    need(any(t.startswith('tests/manager') for t in DB_TESTS), 'Manager DB tests required')
    for name in changed | p.HELPERS | p.DEPLOY | PRIOR:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES | UNIT_FILES | DB_TESTS:
        need(name not in r.HOST_OWNED and
             r.git('--literal-pathspecs', 'ls-tree', head, '--', name).startswith(b'100644 blob '),
             'source mode ' + name)


def settings():
    p.settings()
    rr.safe_env()
    env = r.environment()
    need(env.get('UNDA_ACCESS_MODE') == 'closed-beta' and env.get('META_TRIAL_OWNER_ID')
         and env.get('BILLING_MODE') == 'flitt-sandbox'
         and env.get('SOCIAL_PUBLISHING_ENABLED', 'false') == 'false', 'unexpected beta mode')
    for key in ('SOCIAL_CREATIVE_ENABLED', 'SOCIAL_CREATIVE_TEAM_ENABLED', 'SOCIAL_STUDIO_ENABLED'):
        need(env.get(key, '').strip().lower() != 'false', 'inactive ' + key)
    return {k: v for k, v in env.items() if k.startswith(('SOCIAL_', 'META_', 'UNDA_ACCESS_', 'BILLING_'))}


def operator_check(folder):
    # The cabinet runs its own drafts. Do not leave a separate long-lived
    # operator running a different version if one has been added to this host.
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            if any(a.endswith(b'brand-discovery-worker.mts') for a in (proc / 'cmdline').read_bytes().split(b'\0')):
                need((proc / 'cwd').resolve() == folder, 'separate operator found')
                need(folder != OLD, 'standalone operator requires coordinated restart')
        except (FileNotFoundError, ProcessLookupError):
            pass


def check_stage(save, head, target, active):
    y.check(save, head, target, active)
    for route in ('cabinet/page.js', 'cabinet/brand/route.js', 'api/weekly-planning/route.js'):
        need((target / '.next/server/app' / route).is_file(), 'missing route ' + route)
    for name in r.HOST_OWNED:
        need((target / name).read_bytes() == (OLD / name).read_bytes(), 'overlay drift')
    report = (save / 'test.log').read_text(errors='replace')
    counts = dict(re.findall(r'(?:#|ℹ)\s+(pass|fail|skipped)\s+(\d+)', report))
    if counts:
        need(int(counts.get('pass', '0')) > 0 and counts.get('fail') == '0', 'test results')
        out('TESTS', counts)
    folder = target if active else OLD
    rf.worker(folder)
    p.timers(folder)


SHAPE = """SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='sandbox_checkouts' AND
          ((column_name IN ('manager_extra','next_manager_extra') AND data_type='smallint')
           OR (column_name='manager_base' AND data_type='integer'))"""


def migrated():
    names = r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0053%';").splitlines()
    need(names in ([], [MIGRATION]), 'conflicting migration 0053')
    need(r.sql(SHAPE + ';') == ('3' if names else '0'), 'incomplete Manager schema')
    need(r.sql("SELECT to_regclass('public.sandbox_manager_changes') IS NOT NULL;") ==
         ('t' if names else 'f'), 'incomplete Manager receipts')
    if names:
        r.sql("""BEGIN READ ONLY; SELECT checkout_id,cycle_start,cycle_end,old_limit,new_limit,
                 days,remaining,amount,renew FROM sandbox_manager_changes LIMIT 0; ROLLBACK;""")
    return bool(names)


def migration_sql(head):
    body = r.blob(head, SQL_FILE).decode()
    need(body.strip() and not re.search(r'(?im)^\s*(?:\\|BEGIN\s*;|COMMIT\s*;|ROLLBACK\s*;)', body),
         'migration must run inside one transaction')
    return '\n'.join([
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';",
        'LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;',
        body, "INSERT INTO schema_migrations(name) VALUES ('" + MIGRATION + "');",
        "DO $$ BEGIN IF (" + SHAPE + ") <> 3 THEN RAISE EXCEPTION 'invalid Manager columns'; END IF; END $$;",
        'SELECT checkout_id,cycle_start,cycle_end,old_limit,new_limit,days,remaining,amount,renew '
        'FROM sandbox_manager_changes LIMIT 0;',
        'COMMIT;'])


def migrate(save, target, head):
    applied = migrated()
    need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), 'migration drift')
    im.backup(save, True)
    if not applied:
        r.sql(migration_sql(head), timeout=300)
    need(migrated(), 'migration not applied')
    out('SCHEMA_OK', MIGRATION)


def diagnostics(log):
    # Only synthetic test diagnostics. Never echo a live DB message or a dump.
    if not log.is_file():
        return
    lines = log.read_text(errors='replace').splitlines()
    matches = [s for s in lines if re.search(
        r'not ok |^\s*(?:error|code|location|expected|actual):|tests/manager[^ ]*:\d+|'
        r'^(?:AssertionError|TypeError|Error|Failed to start|systemd-run:|psql:|pg_ctl:|initdb:|FATAL:|ERROR:)', s)]
    for s in matches[:15]:
        out(s[:152])


def integration(save, target, head):
    """Restore just the DDL in a private, socket-only cluster with no clients.
    Tests run in a transient network namespace without the live DB socket,
    app environment or credentials. The checkout and provider are synthetic.
    """
    version = int(r.sql('SHOW server_version_num;')) // 10000
    pg = Path('/usr/lib/postgresql') / str(version) / 'bin'
    need(all((pg / f).is_file() for f in ('initdb','pg_ctl','psql','pg_dump')), 'PostgreSQL binaries')
    old_schema = r.app(pg / 'pg_dump','--schema-only','--no-owner','--no-privileges','--no-comments',
                       '--no-publications','--no-subscriptions','--lock-wait-timeout=5s','-d','unda',timeout=120)
    need(old_schema and b'CREATE TABLE public.sandbox_checkouts' in old_schema, 'schema export')
    work = Path(tempfile.mkdtemp(prefix='.ms-test.', dir=r.ROOT))
    data, sock = work/'pg', work/'socket'
    db, port = 'unda_manager_test', '55479'
    started = False
    log = save / 'integration.log'
    out('ISOLATED_DB', version, len(DB_TESTS), 'files')
    try:
        work.chmod(0o711)
        for folder in (data, sock):
            folder.mkdir(mode=0o700)
            shutil.chown(folder, user='unda', group='unda')
        with log.open('wb') as errors:
            def sql(command, name=db):
                return r.app(pg/'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-p', port, '-d', name,
                             data=command if isinstance(command, bytes) else command.encode(), err=errors, timeout=150)
            r.app(pg/'initdb', '-D', data, '-U', 'unda', '--auth-local=peer', '--auth-host=reject',
                  '--locale=C.UTF-8', '--encoding=UTF8', '--no-sync', err=errors, timeout=90)
            r.app(pg/'pg_ctl','-D',data,'-l',data/'test.log','-w','-t','40','-o',
                  "-F -p " + port + " -k " + str(sock) + " -c listen_addresses='' -c shared_buffers=24MB",
                  'start',err=errors)
            started = True
            need(sql('SHOW data_directory;', 'postgres').decode().strip() == str(data), 'cluster isolation')
            sql('CREATE DATABASE ' + db + ';', 'postgres')
            sql(old_schema)
            if not migrated():
                sql(migration_sql(head))
            need(sql(SHAPE + ';').strip() == b'3', 'disposable migration failed')
            need(sql('SELECT count(*) FROM auth_user; SELECT count(*) FROM sandbox_checkouts;').strip()
                 == b'0\n0', 'integration database must be empty')
            url = 'postgresql:///' + db + '?host=' + str(sock) + '&port=' + port + '&user=unda'
            r.run('systemd-run', '--no-ask-password', '--quiet', '--wait', '--pipe', '--collect',
                  '--uid=unda', '--gid=unda', '--working-directory='+str(target),
                  '-p', 'RuntimeMaxSec=240s', '-p', 'PrivateNetwork=yes', '-p', 'NoNewPrivileges=yes',
                  '-p', 'InaccessiblePaths=/run/postgresql', '/usr/bin/env', '-i',
                  'HOME='+str(sock), 'PATH='+os.environ['PATH'], 'USER=unda', 'LOGNAME=unda', 'LANG=C.UTF-8',
                  'DATABASE_URL='+url, 'PGUSER=unda', 'PGHOST='+str(sock), 'PGPORT='+port, 'PGDATABASE='+db,
                  'BILLING_MODE=flitt-sandbox', 'VISUAL_MODE=test', 'NODE_ENV=test', 'SOCIAL_PUBLISHING_ENABLED=false',
                  '/usr/local/bin/node', '--import', 'tsx', '--test', '--test-reporter=tap',
                  '--test-concurrency=1', *sorted(DB_TESTS), data=b'', out=errors, err=subprocess.STDOUT, timeout=270)
        counts = dict(re.findall(r'^# (pass|fail|skipped|cancelled) (\d+)', log.read_text(errors='replace'), re.M))
        need(int(counts.get('pass','0')) >= len(DB_TESTS) and
             all(counts.get(key) == '0' for key in ('fail','skipped','cancelled')), 'integration results')
        out('ISOLATED_OK', counts)
    except BaseException:
        diagnostics(log)
        raise
    finally:
        if started or (data/'postmaster.pid').is_file():
            r.app(pg/'pg_ctl', '-D', data, '-w', '-t', '40', '-m', 'fast', 'stop')
        shutil.rmtree(work)


def test_copy(head, save, full):
    # Preflight the migration and real Postgres tests before the expensive
    # Next build. Existing overlays and installed dependencies are read-only.
    with tempfile.TemporaryDirectory(prefix='.ms-copy.', dir=r.ROOT) as folder:
        tmp = Path(folder)
        shutil.copytree(OLD, tmp, dirs_exist_ok=True, ignore=shutil.ignore_patterns(
            'node_modules', '.next', 'next-env.d.ts', 'tsconfig.tsbuildinfo', '.env*', '.git'))
        (tmp / 'node_modules').symlink_to(OLD / 'node_modules', target_is_directory=True)
        # Older releases did not always ship their migration fixtures. Test
        # both the schema-only production upgrade and a complete new install.
        migrations = {s for s in r.git('ls-tree', '-r', '-z', '--name-only', head, '--',
                                        'db/migrations/').decode().split('\0')
                      if re.fullmatch(r'db/migrations/[0-9]{4}_[A-Za-z0-9_-]+\.sql', s)}
        need(SQL_FILE in migrations, 'missing integration migration')
        for name in sorted(FILES | DB_TESTS | migrations | TESTS):
            path = tmp / name
            need(path.resolve() == path, 'unexpected source link')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(r.blob(head, name))
        r.run('chown', '-hR', 'root:unda', tmp)
        r.run('chmod', '-R', 'g+rX,go-w', tmp)
        integration(save, tmp, head)
        if full:
            log = save / 'unit.log'
            try:
                with log.open('wb') as dest:
                    r.app('node', '--import', 'tsx', '--test', '--test-reporter=tap',
                          '--test-concurrency=2', *sorted(TESTS), cwd=tmp, out=dest, err=subprocess.STDOUT, timeout=180)
            except BaseException:
                diagnostics(log)
                raise
            out('UNIT_OK', dict(re.findall(r'^# (pass|fail|skipped) (\d+)', log.read_text(errors='replace'), re.M)))
            prepare_public(save, tmp, dry=True)


def public_script(save, target, script, *args):
    log = save / (script + '.log')
    try:
        with log.open('wb') as errors:
            r.app('node', target / 'scripts/public' / script, *args, err=errors, timeout=90)
    except RuntimeError:
        lines = log.read_text(errors='replace').splitlines()
        message = next((s for s in lines if re.match(r'^\w*Error(?: \[\w+\])?:', s)), '')
        raise RuntimeError(script + ': ' + (message or 'see ' + log.name)[:120]) from None


def prepare_public(save, target, dry=False):
    live = p.s.public_root()
    before = p.s.files_of(live)
    work = Path(tempfile.mkdtemp(prefix='.ms.', dir=live.parent))
    stage = work / 'site'
    try:
        work.chmod(0o711)
        r.run('cp', '-a', live, stage)
        r.run('chown', '-R', 'unda:unda', stage)
        public_script(save, target, 'manager.mjs', stage, OLD / 'scripts/public/policies.mjs')
        r.run('chown', '-R', 'root:root', stage)
        r.run('chmod', '-R', 'a+rX,go-w', stage)
        after = p.s.files_of(stage)
        need(before.keys() == after.keys(), 'unexpected public files')
        changed = {name for name in before if before[name] != after[name]}
        need(changed == PUBLIC_CHANGED, 'unexpected public edits ' + str(sorted(changed ^ PUBLIC_CHANGED)))
        public_script(save, target, 'manager-check.mjs', stage)
        if dry:
            shutil.rmtree(work)
            out('PUBLIC_TESTS_OK', len(changed))
            return
        work.chmod(0o700)
        record = dict(live=str(live), stage=str(stage), before=before, after=after)
        tmp = save / 'public.tmp'
        tmp.write_text(json.dumps(record, sort_keys=True))
        tmp.replace(save / 'public.json')
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    out('PUBLIC_TESTS_OK', len(changed))


def verify_public(save, active):
    record = json.loads((save / 'public.json').read_text())
    live, stage = Path(record['live']), Path(record['stage'])
    need(live == p.s.public_root() and stage.parent.parent == live.parent and
         stage.resolve() == stage and stage.name == 'site' and stage.parent.name.startswith('.ms.')
         and stage.parent.stat().st_uid == 0 and not stage.parent.stat().st_mode & 0o077,
         'public checkpoint')
    need(p.s.files_of(live) == record['after' if active else 'before'], 'live public drift')
    need(p.s.files_of(stage) == record['before' if active else 'after'], 'stored public drift')
    p.s.probe_public(live)
    for name in sorted(PUBLIC_ASSETS):
        body = r.run('curl', '-q', '--noproxy', '*', '--resolve', 'unda.pro:443:127.0.0.1',
                     '--max-time', '8', '-fsS', 'https://unda.pro/' + name)
        need(body == (live / name).read_bytes(), 'public asset differs /' + name)
    return record


def coordinated_switch(save, head, target, forward, previous):
    # Block console disconnects while both parts and their recovery are in flight.
    record = verify_public(save, not forward)
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    swapped = False
    try:
        im.switch(save, head, target, forward)
        try:
            check_stage(save, head, target, forward)
            need(settings() == previous, 'runtime setting drift')
            operator_check(target if forward else OLD)
            verify_public(save, not forward)
            p.s.exchange(record)
            swapped = True
            verify_public(save, forward)
            out('PUBLIC_OK', len(PUBLIC_CHANGED))
        except BaseException:
            try:
                if swapped:
                    p.s.exchange(record)
            finally:
                im.switch(save, head, target, not forward)
            verify_public(save, not forward)
            out('RESTORED')
            raise
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)


def main(mode):
    need(mode in ('check', 't', 'p', 's', 'v', 'd', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-manager-' + target.name)
    tests = r.BACKUPS / ('unda-ms-tests-' + target.name)
    tests.mkdir(mode=0o700, exist_ok=True)
    need(tests.resolve() == tests and tests.is_dir() and tests.stat().st_uid == 0
         and not tests.stat().st_mode & 0o077, 'test checkpoint')
    if mode == 'd':
        diagnostics(tests / 'integration.log')
        return diagnostics(tests / 'unit.log')
    active = r.working(r.WEB)
    out(active.name, '->', target.name, len(FILES), 'files')
    need(active in (OLD, target) and target != OLD, 'active release changed')
    baseline = r.BACKUPS / ('unda-prices-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    y.TOOLS = PRIOR | TOOLS
    y.FILES, y.out, rf.out = FILES | UNIT_FILES | DB_TESTS, out, out
    previous = settings()
    p.timers(active)
    need(im.migrated(), 'channels schema missing')
    rf.worker(active)
    r.validate(OLD)
    operator_check(active)
    p.v.check_sources(OLD, sorted(FILES))
    applied = migrated()
    need(not os.path.lexists(OLD / SQL_FILE), 'unexpected migration in prior release')
    for name in (set(TESTS) - FILES - UNIT_FILES) | {'scripts/reel-worker.mts'}:
        need((OLD / name).is_file() and (OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    if active == target:
        need(applied, 'missing Manager schema')
        check_stage(save, head, target, True)
        if mode == 'rollback':
            return coordinated_switch(save, head, target, False, previous)
        verify_public(save, True)
        x.probes(True)
        out('VERIFIED', target.name, 'CABINET_OK BETA_OK WORKERS_OK')
        return
    need(mode not in ('rollback', 'v'), 'inactive patch')
    r.services(OLD)
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    test_copy(head, tests, mode == 't')
    if mode == 't':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = sorted(TESTS)
        r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        m.snapshot_workers(save, target)
    check_stage(save, head, target, False)
    if not (save / 'public.json').exists():
        prepare_public(save, target)
    verify_public(save, False)
    out('PREPARED', target.name)
    if mode == 's':
        p.g.ready()
        rf.idle()
        p.v.check_sources(OLD, sorted(FILES))
        operator_check(OLD)
        need(settings() == previous, 'configuration changed during build')
        migrate(save, target, head)
        coordinated_switch(save, head, target, True, previous)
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
