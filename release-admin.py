"""Put the project admin and the new cabinet menu on top of the active UNDA app.
Run on unda-prod-01 as ubuntu, from a reviewed checkout of the admin-release branch:

  sudo python3 -I release-admin.py <12+ hex SHA> check     read only
  sudo python3 -I release-admin.py <12+ hex SHA> prepare   test and build beside the live app
  sudo python3 -I release-admin.py <12+ hex SHA> switch    back up, migrate, check the data, go live
  sudo python3 -I release-admin.py <12+ hex SHA> verify    read only, after the switch
  sudo python3 -I release-admin.py <12+ hex SHA> rollback  return to the previous app

Only switch and rollback change what visitors get. A failed switch restores the
previous app, proxy rules and settings by itself. Migration 0036 only adds, so it
stays after a rollback and no customer data is ever restored from the backup.
Host overlays (Accounting, frame.tsx, palette.css, page.tsx) are kept as they are.
No mail, payment, publishing or public-site change. No secret is printed.
"""
import fcntl
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

BASE = 'eaceb8e367f292d6abdb85a2ce26ef597b2af121'
MIGRATION = '0036_model_usage.sql'
ADMIN = 'george@theasylum.agency'
ORIGIN = 'https://app.unda.pro'
SCRIPT = Path(__file__).resolve()
ROOT = Path('/srv/unda/releases')
BACKUPS = Path('/var/backups')
WEB = Path('/etc/systemd/system/unda-accounts.service')
JOB = WEB.with_name('unda-strategy.service')
SITE = Path('/etc/nginx/sites-enabled/unda-sandbox')
NGINX = Path('/etc/nginx/nginx.conf')
DROPIN = WEB.with_name(WEB.name + '.d') / '70-admin.conf'
LIVE = {'web': WEB, 'job': JOB, 'site': SITE}
CONF = 'scripts/auth/accounts.conf'
# Never copied from the checkout. The server has its own versions.
HOST_OWNED = {CONF, 'src/app/cabinet/frame.tsx', 'src/app/cabinet/palette.css', 'src/app/page.tsx',
              'package.json', 'package-lock.json'}
# Changed in the repository, not needed on the server.
SKIPPED = {CONF, '.env.example', SCRIPT.name}
ANCHOR = 'cabinet(?:/(?:brand|metrics))?|'
PATHS = 'admin(?:/(?:people(?:/[A-Za-z0-9_-]+)?|money|costs|log|action))?|'
TESTS = ['tests/' + name + '.test.mts' for name in (
    'admin-console', 'research-report', 'study-screen', 'study-metrics', 'study-preview-ui', 'cabinet-research-studio-ui',
    'cabinet-strategy-ui', 'cabinet-week-ui', 'cabinet-discussion-ui', 'cabinet-connections')]
LEASED = ('free_studies', 'brand_discovery_sessions', 'social_strategies', 'weekly_planning_runs',
          'weekly_post_batches', 'visual_generations')
phase = 'start'


def step(name):
    global phase
    phase = name
    print('ADMIN', name, flush=True)


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args, data=None, cwd='/', out=subprocess.PIPE, err=subprocess.PIPE, timeout=60):
    p = subprocess.run(args, input=data, cwd=cwd, stdout=out, stderr=err, timeout=timeout)
    require(not p.returncode, f'{args[0]} failed ({p.returncode})')
    return p.stdout


def git(*args):
    return run('sudo', '-Hu', 'ubuntu', 'git', '-C', SCRIPT.parent, *args)


def blob(commit, name):
    return git('cat-file', 'blob', commit + ':' + name)


def app(*args, **kw):
    return run('sudo', '-Hu', 'unda', 'env', '-i', 'USER=unda', 'LOGNAME=unda', 'LANG=C.UTF-8',
               'HOME=' + pwd.getpwnam('unda').pw_dir, 'PATH=' + os.environ['PATH'], 'NEXT_TELEMETRY_DISABLED=1', *args, **kw)


def sql(statement, timeout=60):
    # Only the error code is kept: a database message can quote a row.
    with tempfile.TemporaryFile() as errors:
        try:
            return app('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-d', 'unda',
                       data=statement.encode(), err=errors, timeout=timeout).decode().strip()
        except RuntimeError:
            errors.seek(0)
            code = re.search(rb'ERROR:\s+([0-9A-Z]{5})\b', errors.read())
            code = code[1].decode() if code else 'unknown'
            raise RuntimeError('a table is busy, nothing was changed, try again' if code == '55P03' else 'database error ' + code) from None


def show(unit, field):
    return run('systemctl', 'show', '-p', field, '--value', unit).decode().strip()


def working(unit):
    return Path(show(unit.name, 'WorkingDirectory'))


def environment():
    pid = int(show(WEB.name, 'MainPID') or 0)
    require(pid > 1, 'the app is not running')
    items = (x.partition(b'=') for x in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0') if x)
    return {k.decode(): v.decode(errors='replace') for k, _, v in items}


def is_admin(env):
    return ADMIN in [x.strip().lower() for x in env.get('UNDA_ADMIN_EMAILS', '').split(',')]


def validate(folder):
    require(folder.parent == ROOT and re.fullmatch('[0-9a-f]{12}', folder.name) and folder.is_dir()
            and not folder.is_symlink() and (folder / '.next/BUILD_ID').is_file(), 'unexpected release folder')


def services(expected):
    validate(expected)
    for path in LIVE.values():
        require(path.is_file() and not path.is_symlink(), 'unexpected setup: ' + path.name)
    for unit in (WEB, JOB):
        require(working(unit) == expected, 'working directory changed: ' + unit.name)
    require(show(JOB.name, 'ActiveState') == 'inactive', 'the weekly review is running, try again later')
    for name in (WEB.name, 'unda-strategy.timer', 'unda-bank-v2.socket'):
        run('systemctl', 'is-active', '--quiet', name)


def probe(path, field='http_code', *extra):
    return run('curl', '-q', '--noproxy', '*', '--resolve', 'app.unda.pro:443:127.0.0.1', '--max-time', '8', '-s',
               '-o', '/dev/null', '-w', '%{' + field + '}', *extra, ORIGIN + path).decode()


def smoke(directory, admin):
    services(directory)
    for page in ('/login', '/register', '/account-mark.svg', '/privacy'):
        require(probe(page) == '200', 'unavailable ' + page)
    for page, target in (('/research', '/register?next='), ('/cabinet', '/login?next=')):
        require(probe(page, 'redirect_url').startswith(ORIGIN + target), 'access check ' + page)
    if (directory / 'src/app/accounting').is_dir():
        require(probe('/accounting') == '307', 'accounting redirect')
    post = ('-d', 'action=request.start&target=' + '0' * 64, '-H')
    if admin:
        for page in ('/admin', '/admin/people', '/admin/people/none', '/admin/money', '/admin/costs', '/admin/log'):
            require(probe(page, 'redirect_url').startswith(ORIGIN + '/login?next='), 'access check ' + page)
        require(probe('/admin/action', 'http_code', *post, 'Origin: ' + ORIGIN) == '401', 'an action without a session')
        require(probe('/admin/action', 'http_code', *post, 'Origin: https://example.invalid') == '403', 'an action from another site')
        require(probe('/admin/other') == '404' and probe('/administrator') == '404', 'the admin rule is too wide')
    else:
        require(probe('/admin') == '404', '/admin is already open')


def changed(commit):
    """Files to copy, and which of them already exist in the base."""
    git('merge-base', '--is-ancestor', BASE, commit)
    require(not git('diff', '--no-renames', '--diff-filter=DT', '--name-only', BASE, commit, '--'), 'a file was removed')
    files = [x for x in git('diff', '--no-renames', '--name-only', '-z', BASE, commit, '--').decode().split('\0') if x]
    files = [x for x in files if x not in SKIPPED]
    old = set(git('ls-tree', '-r', '--name-only', '-z', BASE).decode().split('\0'))
    for name in files:
        require(re.match(r'(src|tests|docs|scripts|db/migrations)/', name) and name not in HOST_OWNED
                and '.env' not in name, 'review path ' + name)
        require(git('--literal-pathspecs', 'ls-tree', commit, '--', name).startswith(b'100644 blob '), 'review file type ' + name)
    require([x for x in files if x.startswith('db/')] == ['db/migrations/' + MIGRATION], 'review migrations')
    return files, old


def sources(directory, commit):
    """The live copy of every file we replace must be the version we started from."""
    files, old = changed(commit)
    keep, drift = [], []
    for name in files:
        path = directory / name
        if name in old:
            same = path.is_file() and not path.is_symlink() and path.read_bytes() == blob(BASE, name)
        else:
            same = not os.path.lexists(path)
        if not same and name.startswith('docs/'):
            print('ADMIN_SKIPPED', name, flush=True)
        elif not same:
            drift.append(name)
        else:
            keep.append(name)
    for name in drift:
        print('ADMIN_DRIFT', name, flush=True)
    require(not drift, f'{len(drift)} live files differ from {BASE[:12]}')
    return keep


def proxy(current):
    require(current.count(ANCHOR) == 1 and 'admin(?:' not in current, 'the proxy rules need a review')
    return current.replace(ANCHOR, ANCHOR + PATHS)


def migrated():
    names = sql('SELECT name FROM schema_migrations;').splitlines()
    require('0035_zernio_v2_linkedin.sql' in names, 'migration history')
    require(not [x for x in names if x.startswith('0036') and x != MIGRATION], 'another migration 0036')
    exists = sql("SELECT to_regclass('model_usage') IS NOT NULL AND to_regclass('admin_actions') IS NOT NULL;") == 't'
    require((MIGRATION in names) == exists, 'migration 0036 is incomplete')
    return exists


def models(commit, env):
    """Model names only. Prices come from the reviewed file, not from this server."""
    priced = set(re.findall(r'\{ model: "([^"]+)"', blob(commit, 'src/application/admin-console/prices.ts').decode()))
    used = sql("""SELECT model||' '||count(*) FROM (
        SELECT model FROM brand_discovery_model_runs UNION ALL SELECT model FROM weekly_planning_model_runs
        UNION ALL SELECT payload->>'model' FROM social_strategy_model_runs UNION ALL SELECT payload->>'model' FROM contextual_note_model_runs
        UNION ALL SELECT model FROM visual_generations WHERE started_at IS NOT NULL) m
        WHERE model ~ '^[A-Za-z0-9._:-]{1,80}$' GROUP BY model ORDER BY count(*) DESC;""").splitlines()
    lines = [x.split(' ') for x in used]
    for name, calls in lines:
        known = re.sub(r'-\d{4}-\d{2}-\d{2}$', '', name) in priced
        print('ADMIN_MODEL', name, 'calls=' + calls, 'price=' + ('known' if known else 'MISSING'), flush=True)
    for key, name in sorted(env.items()):
        if re.fullmatch(r'(OPENAI_[A-Z_]+|SPEECH_TO_TEXT)_MODEL', key) and re.fullmatch('[A-Za-z0-9._:-]{1,80}', name):
            print('ADMIN_SETTING', key, name, 'price=' + ('known' if re.sub(r'-\d{4}-\d{2}-\d{2}$', '', name) in priced else 'MISSING'), flush=True)


def account():
    state = sql(f"""SELECT coalesce(max(CASE WHEN "emailVerified" THEN 'verified' ELSE 'unverified' END),'missing')
        FROM auth_user WHERE lower(email)='{ADMIN}';""")
    print('ADMIN_ACCOUNT', state, flush=True)


def busy():
    return int(sql('SELECT ' + '+'.join(f'(SELECT count(*) FROM {t} WHERE lease_until>now())' for t in LEASED) + ';'))


def allowlist(env):
    """True when the app needs our setting. An existing list is never rewritten."""
    require(not os.path.lexists(DROPIN), 'setting file exists: ' + DROPIN.name)
    if is_admin(env):
        return False
    require('UNDA_ADMIN_EMAILS' not in env, 'UNDA_ADMIN_EMAILS exists without ' + ADMIN + ', add it by hand')
    return True


def node(directory, *args, log=subprocess.DEVNULL, timeout=60):
    """Run a reviewed read-only check with the same database access as the live app."""
    owner, env = pwd.getpwnam('unda'), environment()
    child = {'PATH': os.environ['PATH'], 'HOME': owner.pw_dir, 'USER': 'unda', 'LOGNAME': 'unda', 'NODE_ENV': 'production', 'LANG': 'C.UTF-8'}
    # The address may leave the name to USER or PGUSER, so those come from the service too.
    child.update({k: v for k, v in env.items() if k in ('DATABASE_URL', 'USER', 'LOGNAME') or re.fullmatch('PG[A-Z]+', k)})
    require(child.get('DATABASE_URL'), 'database setting')
    return subprocess.run(['node', *args], cwd=directory, env=child, user=owner.pw_uid, group=owner.pw_gid, extra_groups=[],
                          stdout=subprocess.PIPE, stderr=log, timeout=timeout)


def connection(directory):
    p = node(directory, '-e', "const {Pool}=require('pg');const p=new Pool({connectionString:process.env.DATABASE_URL});"
             "p.query('SELECT 1').then(()=>console.log('OK'),e=>console.log(e.code||'error')).finally(()=>p.end())")
    answer = p.stdout.decode().strip()
    require(p.returncode == 0 and answer == 'OK', 'no database access for the data check: '
            + (answer if re.fullmatch('[A-Za-z0-9_]{1,30}', answer) else 'error'))
    print('ADMIN_DATABASE OK', flush=True)


def data_check(release, backup):
    step('data')
    # Details of a failure can quote customer data. They go to the root-only checkpoint, never to the console.
    with (backup / 'data.log').open('wb') as log:
        p = node(release, '--import', 'tsx', 'scripts/check-admin.mts', log=log, timeout=180)
    for line in p.stdout.decode().splitlines():
        if re.fullmatch(r'ADMIN_[A-Z_]+[A-Za-z0-9 ._:=-]*', line):
            print(line, flush=True)
    require(p.returncode == 0 and b'ADMIN_DATA_OK' in p.stdout, 'an admin page fails on the real data')


def stage(previous, release, backup, commit, files):
    require(min(shutil.disk_usage(ROOT).free, shutil.disk_usage(BACKUPS).free) > 3 * 1024 ** 3, 'less than 3 GB free')
    checkpoint = Path(tempfile.mkdtemp(prefix='unda-admin.', dir=BACKUPS))
    print('ADMIN_CHECKPOINT', checkpoint, flush=True)
    (checkpoint / 'previous').write_text(str(previous))
    (checkpoint / 'commit').write_text(commit)
    for key, path in LIVE.items():
        (checkpoint / key).write_bytes(path.read_bytes())
    for key in ('web', 'job'):
        text = (checkpoint / key).read_text()
        require('WorkingDirectory=' + str(previous) in text, 'unit path')
        (checkpoint / ('next-' + key)).write_text(text.replace(str(previous), str(release)))
    (checkpoint / 'next-site').write_text(proxy((checkpoint / 'site').read_text()))
    if allowlist(environment()):
        (checkpoint / 'next-dropin').write_text('[Service]\nEnvironment=UNDA_ADMIN_EMAILS=' + ADMIN + '\n')
    # Test the new rules in a private copy of the proxy configuration.
    sites = checkpoint / 'sites'
    sites.mkdir()
    for host in SITE.parent.iterdir():
        if host == SITE:
            shutil.copyfile(checkpoint / 'next-site', sites / host.name)
        else:
            (sites / host.name).symlink_to(host)
    config = NGINX.read_text()
    require(config.count(str(SITE.parent) + '/*;') == 1, 'nginx include')
    (checkpoint / 'nginx.conf').write_text(config.replace(str(SITE.parent) + '/*;', str(sites) + '/*;'))
    run('nginx', '-t', '-c', checkpoint / 'nginx.conf')

    deps = previous / 'node_modules'
    require(deps.is_dir() and not deps.is_symlink(), 'dependencies')
    require(not run('find', previous, '(', '-name', 'node_modules', '-o', '-name', '.next', ')',
                    '-prune', '-o', '!', '-type', 'f', '!', '-type', 'd', '-print', '-quit'), 'the live source contains links')
    tmp = Path(tempfile.mkdtemp(prefix='admin.', dir=ROOT))
    try:
        shutil.copytree(previous, tmp, dirs_exist_ok=True, ignore=shutil.ignore_patterns(
            'node_modules', '.next', 'next-env.d.ts', 'tsconfig.tsbuildinfo', '.env*', '.git'))
        for name in files:
            (tmp / name).parent.mkdir(parents=True, exist_ok=True)
            (tmp / name).write_bytes(blob(commit, name))
        shutil.copyfile(checkpoint / 'next-site', tmp / CONF)
        run('cp', '-a', '--reflink=auto', deps, tmp / 'node_modules', timeout=240)
        run('chown', '-R', 'unda:unda', tmp)
        for name, args in (('test', ['node', '--import', 'tsx', '--test', '--test-concurrency=2', *TESTS]),
                           ('build', ['npm', 'run', 'build'])):
            step(name)
            log = checkpoint / (name + '.log')
            try:
                with log.open('wb') as target:
                    app(*args, cwd=tmp, out=target, err=subprocess.STDOUT, timeout=600)
            except RuntimeError:
                for line in log.read_text(errors='replace').splitlines():
                    if re.match(r'not ok |(?:\./)?(?:src|tests|scripts)/[\w./()\[\]-]+.*(?:error TS\d+|:\d+:\d+)|Type error:', line):
                        print(line[:180], flush=True)
                raise
        for name in ('.next/BUILD_ID', '.next/server/app/admin/[[...section]]/page.js', '.next/server/app/admin/action/route.js'):
            require((tmp / name).is_file(), 'missing ' + name)
        cache = tmp / '.next/cache'
        cache.mkdir(exist_ok=True)
        run('chown', '-R', 'root:unda', tmp)
        run('chmod', '-R', 'g+rX,go-w', tmp)
        run('chown', '-R', 'unda:unda', cache)
        for name in files:
            require((tmp / name).read_bytes() == blob(commit, name), 'the build changed ' + name)
        for name in HOST_OWNED - {CONF}:
            require((tmp / name).read_bytes() == (previous / name).read_bytes(), 'a host file changed: ' + name)
        services(previous)
        tmp.rename(release)
        checkpoint.rename(backup)
    finally:
        if tmp.is_dir():
            shutil.rmtree(tmp)
    print('ADMIN_PREPARED', release.name, flush=True)


def migrate(release, backup):
    step('backup')
    dump = Path(tempfile.mkdtemp(prefix='database.', dir=backup)) / 'unda.dump'
    with dump.open('xb') as target:
        app('pg_dump', '-Fc', '--lock-wait-timeout=10s', '-d', 'unda', out=target, timeout=300)
    contents = run('pg_restore', '-l', dump)
    for table in (b'schema_migrations', b'auth_user', b'free_studies', b'sandbox_checkouts'):
        require(b'TABLE DATA public ' + table + b' ' in contents, 'incomplete backup')
    run('pg_restore', '-f', '/dev/null', dump, timeout=300)
    print('ADMIN_BACKUP', dump, dump.stat().st_size, flush=True)
    if migrated():
        print('ADMIN_MIGRATION already applied', flush=True)
        return
    step('migration')
    body = (release / 'db/migrations' / MIGRATION).read_text()
    # One transaction: either everything is added or nothing is.
    sql("BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';\n" + body
        + "\nINSERT INTO schema_migrations(name) VALUES ('" + MIGRATION + "'); COMMIT;", timeout=300)
    require(migrated(), 'migration ledger')


def install(data, dest, like):
    st = like.stat()
    fd, name = tempfile.mkstemp(prefix='.unda-admin.', dir=dest.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            os.fchown(fd, st.st_uid, st.st_gid)
            os.fchmod(fd, st.st_mode & 0o777)
            f.flush()
            os.fsync(fd)
        os.replace(name, dest)
    finally:
        Path(name).unlink(missing_ok=True)


def activate(backup, directory, prefix):
    for key, path in LIVE.items():
        install((backup / (prefix + key)).read_bytes(), path, path)
    dropin = backup / 'next-dropin'
    if dropin.is_file():
        if prefix:
            DROPIN.parent.mkdir(mode=0o755, exist_ok=True)
            DROPIN.parent.chmod(DROPIN.parent.stat().st_mode | 0o555)
            install(dropin.read_bytes(), DROPIN, WEB)
        else:
            DROPIN.unlink(missing_ok=True)
    run('nginx', '-t')
    run('systemctl', 'daemon-reload')
    run('systemctl', 'restart', WEB.name)
    run('systemctl', 'reload', 'nginx')
    expected = '307' if prefix else '404'
    for _ in range(30):
        try:
            if probe('/login') == '200' and probe('/admin') == expected:
                break
        except RuntimeError:
            pass
        time.sleep(1)
    time.sleep(1)  # requests still held by the old proxy workers
    require(is_admin(environment()) or not prefix, 'the app did not receive the admin address')
    smoke(directory, bool(prefix))


def installed(backup, prefix):
    for key, path in LIVE.items():
        require((backup / (prefix + key)).read_bytes() == path.read_bytes(), 'configuration changed: ' + path.name)
    ours = (backup / 'next-dropin').is_file()
    if prefix and ours:
        require(DROPIN.is_file() and DROPIN.read_bytes() == (backup / 'next-dropin').read_bytes(), 'setting changed: ' + DROPIN.name)
    else:
        require(not os.path.lexists(DROPIN), 'setting file exists: ' + DROPIN.name)


def execute(mode, sha):
    commit = git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(sha) and SCRIPT.read_bytes() == blob(commit, SCRIPT.name), 'use the reviewed commit')
    release, active = ROOT / commit[:12], working(WEB)
    backup = BACKUPS / ('unda-admin-' + release.name)
    print('ADMIN_ACTIVE', active, flush=True)
    if mode in ('check', 'prepare'):
        step('check')
        require(not os.path.lexists(release) and not os.path.lexists(backup), 'this commit is already prepared')
        smoke(active, False)
        run('nginx', '-t')
        proxy(SITE.read_text())
        env = environment()
        print('ADMIN_ALLOWLIST', 'will be added' if allowlist(env) else 'already set', flush=True)
        connection(active)
        account()
        models(commit, env)
        print('ADMIN_MIGRATION', 'already applied' if migrated() else 'pending', flush=True)
        print('ADMIN_WORK_IN_PROGRESS', busy(), flush=True)
        files = sources(active, commit)
        print('ADMIN_CHECK_OK', len(files), 'files', flush=True)
        if mode == 'prepare':
            stage(active, release, backup, commit, files)
        return

    require(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid == 0
            and (backup / 'commit').read_text() == commit, 'run prepare first')
    previous = Path((backup / 'previous').read_text())
    validate(previous)
    validate(release)
    if mode == 'switch':
        step('preflight')
        smoke(previous, False)
        installed(backup, '')
        sources(previous, commit)
        require(not run('find', release, '-path', release / '.next/cache', '-prune', '-o',
                        '!', '-user', 'root', '-print', '-quit'), 'release ownership')
        # A restart would cut off a study or a plan that is being written right now.
        require(busy() == 0, 'UNDA is working for a client, try again in a few minutes')
        migrate(release, backup)
        data_check(release, backup)
        require(busy() == 0, 'UNDA is working for a client, try again in a few minutes')
        step('switch')
        # Keep the switch and any recovery together if the console disconnects.
        signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
        try:
            activate(backup, release, 'next-')
        except BaseException as error:
            print('ADMIN_RESTORING', str(error) if type(error) is RuntimeError else type(error).__name__, flush=True)
            activate(backup, previous, '')
            print('ADMIN_RESTORED', previous.name, flush=True)
            raise
        print('ADMIN_LIVE', release.name, ORIGIN + '/admin', flush=True)
        return
    services(release)
    installed(backup, 'next-')
    if mode == 'verify':
        step('verify')
        require(is_admin(environment()), 'the app did not receive the admin address')
        smoke(release, True)
        account()
        data_check(release, backup)
        print('ADMIN_VERIFIED', release.name, flush=True)
        return
    step('rollback')
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    activate(backup, previous, '')
    print('ADMIN_RESTORED', previous.name, flush=True)


if __name__ == '__main__':
    try:
        os.umask(0o077)
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        require(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
                and socket.gethostname().split('.')[0] == 'unda-prod-01', 'run on unda-prod-01 as ubuntu with sudo')
        require(len(sys.argv) in (2, 3) and re.fullmatch('[0-9a-f]{12,40}', sys.argv[1]), 'arguments')
        mode = sys.argv[2] if len(sys.argv) == 3 else 'check'
        require(mode in ('check', 'prepare', 'switch', 'verify', 'rollback'), 'arguments')
        with open('/run/lock/unda-public.lock', 'a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise RuntimeError('another release is running') from None
            execute(mode, sys.argv[1])
    except Exception as error:
        tb, line = error.__traceback__, 0
        while tb:
            if tb.tb_frame.f_code.co_filename == __file__ and tb.tb_frame.f_code.co_name not in ('require', 'run', 'app', 'sql', 'git'):
                line = tb.tb_lineno
            tb = tb.tb_next
        print('ADMIN_STOP', phase, '|', str(error)[:160] if type(error) is RuntimeError else type(error).__name__, '| line', line, flush=True)
        sys.exit(1)
