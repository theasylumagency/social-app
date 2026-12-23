"""Install personal offers on the existing UNDA cabinet. Run as ubuntu on unda-prod-01.

    sudo python3 -I release-offers.py <12+ hex SHA> check
    sudo python3 -I release-offers.py <12+ hex SHA> prepare
    sudo python3 -I release-offers.py <12+ hex SHA> keys      # optional, interactive, create once
    sudo python3 -I release-offers.py <12+ hex SHA> switch
    sudo python3 -I release-offers.py <12+ hex SHA> verify
    sudo python3 -I release-offers.py <12+ hex SHA> auth      # optional OAuth check only
    sudo python3 -I release-offers.py <12+ hex SHA> rollback
    sudo python3 -I release-offers.py <12+ hex SHA> patch       # from the initial BOG release only
    sudo python3 -I release-offers.py <12+ hex SHA> undo-patch

Only switch, patch and their rollback commands change the live app. Keep all existing host overlays,
admin settings and data. Rollback leaves the additive migration in place.
Only keys creates /etc/unda/bog.env (root:root 0600) after successful OAuth.
Skipping keys keeps paid checkouts disabled when this file is absent. If keys
is used after switching, restart unda-accounts.service before verify and auth.
No command creates an order, payment or refund.
"""
import fcntl
import getpass
import os
from pathlib import Path
import pwd
import re
import resource
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import warnings

BASE = '12507925c1fd0504e350440065bcbf7e7756bc2b'
PATCH_BASE = '233bfc3d7057958ecfd31de99fb6643c0f558c16'
MIGRATION = '0037_personal_offers.sql'
ADMIN = 'george@theasylum.agency'
ORIGIN = 'https://app.unda.pro'
SCRIPT = Path(__file__).resolve()
ROOT = Path('/srv/unda/releases')
BACKUPS = Path('/var/backups')
WEB = Path('/etc/systemd/system/unda-accounts.service')
JOB = WEB.with_name('unda-strategy.service')
SITE = Path('/etc/nginx/sites-enabled/unda-sandbox')
NGINX = Path('/etc/nginx/nginx.conf')
ADMIN_CONF = WEB.with_name(WEB.name + '.d') / '70-admin.conf'
DROPIN = ADMIN_CONF.with_name('80-offers.conf')
ENV = Path('/etc/unda/bog.env')
KEYS = ('BOG_CLIENT_ID', 'BOG_CLIENT_SECRET')
KEY_FORMAT = re.compile(r'[A-Za-z0-9._~+/=@-]{1,512}')
SETTING = b'[Service]\nEnvironmentFile=-/etc/unda/bog.env\n'
LIVE = {'web': WEB, 'job': JOB, 'site': SITE}
CONF = 'scripts/auth/accounts.conf'
# Never copied from the checkout. The server has its own versions.
HOST_OWNED = {CONF, 'src/app/cabinet/frame.tsx', 'src/app/cabinet/palette.css', 'src/app/page.tsx',
              'package.json', 'package-lock.json'}
# Changed in the repository, not needed on the server.
SKIPPED = {CONF, '.env.example', SCRIPT.name}
# Repeat character classes instead of putting unquoted braces in nginx regexps.
HEX = '[0-9a-f]'
UUID = '-'.join([HEX * 8, HEX * 4, '4' + HEX * 3, '[89ab]' + HEX * 3, HEX * 12])
ANCHOR = 'admin(?:/(?:people(?:/[A-Za-z0-9_-]+)?|money|costs|log|action))?|'
PATHS = 'admin/offers(?:/action)?|offer/' + UUID + '(?:/action)?|payment/bog/' + UUID + '|api/billing/bog/callback|'
FORM = '    ~^POST:/sandbox/pay$ $binary_remote_addr;'
RATE = '    ~^POST:/(?:admin/offers|offer/' + UUID + ')/action/?$ $binary_remote_addr;'
# The gateway suite mocks every HTTP call. UI and admin suites use local fixtures only.
# Never discover test files here. Integration suites use a separate disposable database.
TESTS = ['tests/admin-console.test.mts', 'tests/admin-offers.test.mts',
         'tests/offer-ui.test.mts', 'tests/bog-gateway.test.mjs']
LEASED = ('free_studies', 'brand_discovery_sessions', 'social_strategies', 'weekly_planning_runs',
          'weekly_post_batches', 'visual_generations')
phase = 'start'


def step(name):
    global phase
    phase = name
    print('OFFERS', name, flush=True)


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


def check_csp(text):
    for policy in re.findall(r'(?i)\bform-action\s+([^;"\n]+)', text):
        allowed = policy.split()
        require("'self'" in allowed and "'none'" not in allowed,
                'review form-action for same-site posts')


def smoke(directory, offers):
    services(directory)
    require(is_admin(environment()), 'existing admin configuration missing')
    for page in ('/login', '/register', '/account-mark.svg', '/privacy'):
        require(probe(page) == '200', 'unavailable ' + page)
    for page, target in (('/research', '/register?next='), ('/cabinet', '/login?next='), ('/admin', '/login?next=')):
        require(probe(page, 'redirect_url').startswith(ORIGIN + target), 'access check ' + page)
    if (directory / 'src/app/accounting').is_dir():
        require(probe('/accounting') == '307', 'accounting redirect')
    trace = '00000000-0000-4000-8000-000000000000'
    invitation, payment = '/offer/' + trace, '/payment/bog/' + trace
    if not offers:
        for page in ('/admin/offers', invitation, payment, '/api/billing/bog/callback'):
            require(probe(page) == '404', 'unexpected existing route ' + page)
        return
    require(probe('/admin/offers', 'redirect_url').startswith(ORIGIN + '/login?next='), 'admin access check')
    require(probe(invitation) == '200', 'invitation landing page')
    response = run('curl', '-q', '--noproxy', '*', '--resolve', 'app.unda.pro:443:127.0.0.1', '--max-time', '8',
                   '-s', '-D', '-', '-o', '/dev/null', ORIGIN + invitation).decode(errors='replace')
    for header in response.splitlines():
        if header.lower().startswith('content-security-policy:'):
            check_csp(header)
    require(probe(payment, 'redirect_url').startswith(ORIGIN + '/login?next='), 'bank return access check')
    require(probe(payment, 'redirect_url', '-d', '') == ORIGIN + payment, 'bank POST return')
    for action, status in (('/admin/offers/action', '401'), (invitation + '/action', '303')):
        for origin, expected in ((ORIGIN, status), ('https://example.invalid', '403')):
            actual = probe(action, 'http_code', '-d', 'action=invalid', '-H', 'Origin: ' + origin)
            require(actual == expected, 'unauthorized form check ' + action + ' got ' + actual)
    unsigned = probe('/api/billing/bog/callback', 'http_code', '-H', 'Content-Type: application/json', '-d', '{}')
    require(unsigned == '401', 'unsigned callback not rejected: ' + unsigned)
    for page in ('/offer/none', invitation + '/other', '/payment/bog/none', '/admin/offers/other',
                 '/api/billing/bog/other', '/api/billing/bog/callback/other'):
        require(probe(page) == '404', 'proxy allowlist too broad ' + page)


def changed(commit):
    """Files to copy, and which of them already exist in the base."""
    git('merge-base', '--is-ancestor', BASE, commit)
    require(not git('diff', '--no-renames', '--diff-filter=DT', '--name-only', BASE, commit, '--',
                    ':(exclude)docs/**'), 'a file was removed')
    files = [x for x in git('diff', '--no-renames', '--name-only', '-z', BASE, commit, '--',
                            ':(exclude)docs/**').decode().split('\0') if x]
    files = [x for x in files if x not in SKIPPED and (not x.startswith('tests/') or x in TESTS)]
    old = set(git('ls-tree', '-r', '--name-only', '-z', BASE).decode().split('\0'))
    for name in files:
        require(re.fullmatch(r'(?:src|tests|scripts|db/migrations)/[a-zA-Z0-9./_()\[\]-]+', name) and '..' not in Path(name).parts and name not in HOST_OWNED
                and '.env' not in name, 'review path ' + name)
        require(git('--literal-pathspecs', 'ls-tree', commit, '--', name).startswith(b'100644 blob '), 'review file type ' + name)
    require([x for x in files if x.startswith('db/')] == ['db/migrations/' + MIGRATION], 'review migrations')
    for name in ('src/lib/billing/bog.mjs', 'src/lib/billing/bog.d.mts', 'src/lib/billing/offers.ts',
                 'src/app/offer/[code]/page.tsx', 'src/app/offer/[code]/action/route.ts',
                 'src/app/payment/bog/[id]/route.ts', 'src/app/api/billing/bog/callback/route.ts',
                 'src/app/admin/offers/action/route.ts', 'tests/bog-gateway.test.mjs'):
        require(name in files, 'missing reviewed source ' + name)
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
        if not same:
            drift.append(name)
        else:
            keep.append(name)
    for name in drift:
        print('OFFERS_DRIFT', name, flush=True)
    require(not drift, f'{len(drift)} live files differ from {BASE[:12]}')
    return keep


def proxy(current):
    require(current.count(ANCHOR) == 1 and current.count(FORM) == 1 and 'admin/offers' not in current
            and 'payment/bog' not in current and 'api/billing/bog' not in current, 'review the live allowlist')
    require(current.count('map "$request_method:$uri" $unda_form {') == 1 and
            current.count('limit_req zone=unda_form ') == 1, 'review form controls')
    # The file may also contain policies for unrelated static assets. Check
    # the actual invitation response in smoke(), without changing any CSP.
    return current.replace(ANCHOR, ANCHOR + PATHS).replace(FORM, FORM + '\n' + RATE)


def migrated():
    names = sql('SELECT name FROM schema_migrations;').splitlines()
    require('0036_model_usage.sql' in names, 'admin migration missing')
    require(not [x for x in names if x.startswith('0037') and x != MIGRATION], 'another migration 0037')
    count = int(sql("""SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND
        (relname IN ('personal_offers','offer_payments','offer_events') AND relkind='r'
        OR relname='billing_access' AND relkind='v');"""))
    require(count == (4 if MIGRATION in names else 0), 'migration 0037 is incomplete')
    return count == 4


def account():
    require(sql(f"""SELECT count(*) FROM auth_user
        WHERE lower(email)='{ADMIN}' AND "emailVerified";""") == '1', 'verified admin required')
    count = int(sql(f"""SELECT count(*) FROM brands b
        JOIN workspaces w ON w.id=b.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
        LEFT JOIN brand_profiles p ON p.brand_id=b.id
        WHERE lower(u.email)='{ADMIN}' AND NOT coalesce(p.archived,false);"""))
    print('OFFERS_ADMIN verified, active brands', count, flush=True)


def busy():
    return int(sql('SELECT ' + '+'.join(f'(SELECT count(*) FROM {t} WHERE lease_until>now())' for t in LEASED) + ';'))


def admin_setting():
    if not os.path.lexists(ADMIN_CONF):
        return b''
    require(ADMIN_CONF.is_file() and not ADMIN_CONF.is_symlink(), 'unexpected admin drop-in')
    return ADMIN_CONF.read_bytes()


def key_file():
    if os.path.lexists(ENV.parent):
        st = ENV.parent.lstat()
        require(ENV.parent.is_dir() and not ENV.parent.is_symlink() and st.st_uid == 0
                and not st.st_mode & 0o022, 'check BOG settings directory')
    if not os.path.lexists(ENV):
        return {}
    st = ENV.lstat()
    require(ENV.is_file() and not ENV.is_symlink() and st.st_uid == st.st_gid == 0
            and st.st_mode & 0o7777 == 0o600 and st.st_size < 8192, 'check BOG file owner and permissions')
    settings = {}
    for line in ENV.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        name, _, value = line.partition('=')
        require(name in KEYS and name not in settings and KEY_FORMAT.fullmatch(value),
                'BOG file must contain only the two unquoted credentials')
        settings[name] = value
    require(not settings or set(settings) == set(KEYS), 'incomplete BOG credentials')
    return settings


def credentials(active=False):
    settings = key_file()
    if active:
        env = environment()
        require(all(env.get(k, '') == settings.get(k, '') for k in KEYS),
                'BOG credentials not synchronized with the service')
    print('OFFERS_GATEWAY', 'configured' if settings else 'disabled', flush=True)
    return bool(settings)


def oauth(settings):
    # https://api.bog.ge/docs/payments/authentication
    # The credentials travel only through an anonymous pipe, never argv or the child environment.
    owner = pwd.getpwnam('unda')
    pair = ':'.join(settings[k] for k in KEYS).encode('ascii')
    js = """import {readFileSync} from 'node:fs';
    try {
      const basic = readFileSync(0).toString('base64');
      const r=await fetch('https://oauth2.bog.ge/auth/realms/bog/protocol/openid-connect/token',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
        headers:{'Content-Type':'application/x-www-form-urlencoded',Authorization:'Basic '+basic},
        body:'grant_type=client_credentials'
      });
      const data=r.ok?await r.json():null;
      if (data?.token_type?.toLowerCase()!=='bearer' || typeof data.access_token!=='string' ||
          !data.access_token.trim()) process.exitCode=1;
    } catch {process.exitCode=1}"""
    code = subprocess.run(['node', '--input-type=module', '-e', js], cwd='/', input=pair,
                          env={'PATH': os.environ['PATH']}, user=owner.pw_uid,
                          group=owner.pw_gid, extra_groups=[], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=15).returncode
    require(code == 0, 'BOG OAuth check failed')
    print('OFFERS_AUTH OK', flush=True)


def provision():
    require(os.geteuid() == 0 and sys.stdin.isatty() and sys.stderr.isatty(), 'interactive sudo required')
    require(not os.path.lexists(ENV), 'BOG file exists, refusing to replace it')
    key_file()  # Verify parent permissions before asking for any credentials.
    require(not any(environment().get(k) for k in KEYS), 'the service already has BOG credentials')
    with warnings.catch_warnings():
        # getpass would otherwise warn and fall back to an echoing terminal.
        warnings.simplefilter('error', getpass.GetPassWarning)
        settings = {name: getpass.getpass(name + ' (hidden): ') for name in KEYS}
    require(all(KEY_FORMAT.fullmatch(value) for value in settings.values()), 'BOG credential format')
    oauth(settings)
    ENV.parent.mkdir(mode=0o700, exist_ok=True)
    require(not key_file() and not os.path.lexists(ENV), 'BOG file already exists')
    fd, temp = tempfile.mkstemp(prefix='.bog.', dir=ENV.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            os.fchown(fd, 0, 0)
            os.fchmod(fd, 0o600)
            f.write(''.join(k + '=' + settings[k] + '\n' for k in KEYS).encode('ascii'))
            f.flush()
            os.fsync(fd)
        # Atomic publish without replacing an existing file, even in a race.
        os.link(temp, ENV, follow_symlinks=False)
    finally:
        Path(temp).unlink(missing_ok=True)
    require(key_file() == settings, 'could not verify stored credentials')
    print('OFFERS_KEYS saved, service unchanged', flush=True)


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
    print('OFFERS_DATABASE OK', flush=True)


def data_check(release, backup):
    step('data')
    require(migrated(), 'migration required')
    sql('BEGIN READ ONLY; SELECT 1 FROM billing_access LIMIT 1; SELECT 1 FROM offer_payments LIMIT 1; '
        'SELECT 1 FROM offer_events LIMIT 1; COMMIT;')
    # Details of a failure can quote customer data. They go to the root-only checkpoint, never to the console.
    with (backup / 'data.log').open('wb') as log:
        p = node(release, '--import', 'tsx', 'scripts/check-admin.mts', log=log, timeout=180)
    for line in p.stdout.decode().splitlines():
        if re.fullmatch(r'ADMIN_[A-Z_]+[A-Za-z0-9 ._:=-]*', line):
            print(line, flush=True)
    require(p.returncode == 0 and b'ADMIN_DATA_OK' in p.stdout, 'an admin page fails on the real data')


def stage(previous, release, backup, commit, files, *, app_only=False):
    require(min(shutil.disk_usage(ROOT).free, shutil.disk_usage(BACKUPS).free) > 3 * 1024 ** 3, 'less than 3 GB free')
    checkpoint = Path(tempfile.mkdtemp(prefix='unda-offers.', dir=BACKUPS))
    print('OFFERS_CHECKPOINT', checkpoint, flush=True)
    (checkpoint / 'previous').write_text(str(previous))
    (checkpoint / 'commit').write_text(commit)
    for key, path in LIVE.items():
        (checkpoint / key).write_bytes(path.read_bytes())
    for key in ('web', 'job'):
        text = (checkpoint / key).read_text()
        require('WorkingDirectory=' + str(previous) in text, 'unit path')
        (checkpoint / ('next-' + key)).write_text(text.replace(str(previous), str(release)))
    site = (checkpoint / 'site').read_text()
    (checkpoint / 'next-site').write_text(site if app_only else proxy(site))
    (checkpoint / 'previous-admin').write_bytes(admin_setting())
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
    tmp = Path(tempfile.mkdtemp(prefix='offers.', dir=ROOT))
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
        for name in ('.next/BUILD_ID', '.next/server/app/admin/[[...section]]/page.js', '.next/server/app/admin/action/route.js',
                     '.next/server/app/admin/offers/action/route.js', '.next/server/app/offer/[code]/page.js',
                     '.next/server/app/offer/[code]/action/route.js', '.next/server/app/payment/bog/[id]/route.js',
                     '.next/server/app/api/billing/bog/callback/route.js'):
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
    print('OFFERS_PREPARED', release.name, flush=True)


def migrate(release, backup):
    step('backup')
    dump = Path(tempfile.mkdtemp(prefix='database.', dir=backup)) / 'unda.dump'
    with dump.open('xb') as target:
        app('pg_dump', '-Fc', '--lock-wait-timeout=10s', '-d', 'unda', out=target, timeout=300)
    contents = run('pg_restore', '-l', dump)
    tables = [b'schema_migrations', b'auth_user', b'free_studies', b'sandbox_checkouts', b'admin_actions']
    if migrated():
        tables += [b'personal_offers', b'offer_payments', b'offer_events']
    for table in tables:
        require(b'TABLE DATA public ' + table + b' ' in contents, 'incomplete backup')
    run('pg_restore', '-f', '/dev/null', dump, timeout=300)
    print('OFFERS_BACKUP', dump, dump.stat().st_size, flush=True)
    if migrated():
        print('OFFERS_MIGRATION already applied', flush=True)
        return
    step('migration')
    body = (release / 'db/migrations' / MIGRATION).read_text()
    # One transaction: either everything is added or nothing is.
    sql("BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';\n" + body
        + "\nINSERT INTO schema_migrations(name) VALUES ('" + MIGRATION + "'); COMMIT;", timeout=300)
    require(migrated(), 'migration ledger')


def install(data, dest, like):
    st = like.stat()
    fd, name = tempfile.mkstemp(prefix='.unda-offers.', dir=dest.parent)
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
    if prefix:
        if not DROPIN.parent.exists():
            DROPIN.parent.mkdir()
            DROPIN.parent.chmod(0o755)
        install(SETTING, DROPIN, WEB)
    elif os.path.lexists(DROPIN):
        require(DROPIN.is_file() and not DROPIN.is_symlink() and DROPIN.read_bytes() == SETTING, 'drop-in changed')
        DROPIN.unlink()
    run('nginx', '-t')
    run('systemctl', 'daemon-reload')
    run('systemctl', 'restart', WEB.name)
    run('systemctl', 'reload', 'nginx')
    expected = '307' if prefix else '404'
    for _ in range(30):
        try:
            if probe('/login') == '200' and probe('/admin/offers') == expected:
                break
        except RuntimeError:
            pass
        time.sleep(1)
    time.sleep(1)  # requests still held by the old proxy workers
    installed(backup, prefix)
    if prefix:
        credentials(True)
    smoke(directory, bool(prefix))


def installed(backup, prefix):
    require(not DROPIN.parent.is_symlink(), 'linked service directory')
    for key, path in LIVE.items():
        require((backup / (prefix + key)).read_bytes() == path.read_bytes(), 'configuration changed: ' + path.name)
    require((backup / 'previous-admin').read_bytes() == admin_setting(), 'admin drop-in changed')
    if prefix:
        require(DROPIN.is_file() and not DROPIN.is_symlink() and DROPIN.read_bytes() == SETTING, 'setting changed: ' + DROPIN.name)
    else:
        require(not os.path.lexists(DROPIN), 'setting file exists: ' + DROPIN.name)


def patch(mode, commit, release, backup):
    """Patch one app module on top of the verified checkout. No DB, nginx or credential writes."""
    previous = ROOT / PATCH_BASE[:12]
    origin_backup = BACKUPS / ('unda-offers-' + previous.name)
    target = 'src/lib/billing/offers.ts'
    require(git('rev-parse', 'HEAD^').decode().strip() == PATCH_BASE, 'unexpected patch base')
    require(set(git('diff', '--name-only', PATCH_BASE, commit).decode().splitlines()) ==
            {target, SCRIPT.name, 'tests/personal-offers.integration.test.mts'}, 'unexpected patch contents')
    undo = mode == 'undo-patch'
    current, next_dir = (release, previous) if undo else (previous, release)
    validate(previous)
    smoke(current, True)
    installed(backup if undo else origin_backup, 'next-')
    require(credentials(True) and migrated(), 'need the configured gateway and existing tables')
    require((previous / target).read_bytes() == blob(PATCH_BASE, target), 'live billing source drift')
    if not undo and not os.path.lexists(backup):
        require(not os.path.lexists(release), 'release exists without backup')
        stage(previous, release, backup, commit, [target], app_only=True)
    validate(release)
    require(not backup.is_symlink() and backup.stat().st_uid == 0 and (backup / 'commit').read_text() == commit
            and (backup / 'previous').read_text() == str(previous), 'unexpected patch checkpoint')
    require((release / target).read_bytes() == blob(commit, target), 'patch source drift')
    data_check(next_dir, backup)
    smoke(current, True)
    installed(backup if undo else origin_backup, 'next-')
    for key, path in LIVE.items():
        require((backup / (('next-' if undo else '') + key)).read_bytes() == path.read_bytes(), 'host drift ' + key)
    require(busy() == 0, 'client work in progress, retry later')
    require(sql("SELECT count(*) FROM personal_offers WHERE status IN ('processing','refund_pending');") == '0',
            'payment in progress, retry later')

    def restart(folder):
        for key in ('web', 'job'):
            source = backup / (('next-' if folder == release else '') + key)
            install(source.read_bytes(), LIVE[key], LIVE[key])
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', WEB.name)
        for _ in range(30):
            try:
                if probe('/login') == '200':
                    break
            except RuntimeError:
                pass
            time.sleep(1)
        installed(backup if folder == release else origin_backup, 'next-')
        require(credentials(True), 'gateway settings')
        smoke(folder, True)

    step('patch')
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        restart(next_dir)
    except BaseException:
        restart(current)
        print('OFFERS_RESTORED', current.name, flush=True)
        raise
    print('OFFERS_LIVE', next_dir.name, flush=True)


def execute(mode, sha):
    commit = git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(sha) and SCRIPT.read_bytes() == blob(commit, SCRIPT.name), 'use the reviewed commit')
    release, active = ROOT / commit[:12], working(WEB)
    backup = BACKUPS / ('unda-offers-' + release.name)
    print('OFFERS_ACTIVE', active, flush=True)
    if mode in ('patch', 'undo-patch'):
        return patch(mode, commit, release, backup)
    if mode in ('check', 'prepare'):
        step('check')
        require(not os.path.lexists(release) and not os.path.lexists(backup), 'this commit is already prepared')
        smoke(active, False)
        run('nginx', '-t')
        proxy(SITE.read_text())
        require(not os.path.lexists(DROPIN), 'setting file exists: ' + DROPIN.name)
        require(not DROPIN.parent.is_symlink(), 'linked service directory')
        credentials()
        connection(active)
        account()
        print('OFFERS_MIGRATION', 'already applied' if migrated() else 'pending', flush=True)
        print('OFFERS_WORK_IN_PROGRESS', busy(), flush=True)
        files = sources(active, commit)
        print('OFFERS_CHECK_OK', len(files), 'files', flush=True)
        if mode == 'prepare':
            stage(active, release, backup, commit, files)
        return

    require(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid == 0
            and (backup / 'commit').read_text() == commit, 'run prepare first')
    previous = Path((backup / 'previous').read_text())
    if previous.name == PATCH_BASE[:12]:
        require(mode in ('auth', 'verify'), 'use patch or undo-patch for this release')
    validate(previous)
    validate(release)
    if mode == 'keys':
        step('keys')
        require(active in (previous, release), 'active release changed')
        services(active)
        installed(backup, 'next-' if active == release else '')
        require(is_admin(environment()), 'existing admin configuration missing')
        account()
        provision()
        return
    if mode == 'switch':
        step('preflight')
        smoke(previous, False)
        installed(backup, '')
        account()
        credentials()
        files = sources(previous, commit)
        for name in files:
            require((release / name).read_bytes() == blob(commit, name), 'prepared file changed ' + name)
        for name in HOST_OWNED - {CONF}:
            require((release / name).read_bytes() == (previous / name).read_bytes(), 'host file changed ' + name)
        require((backup / 'next-site').read_text() == proxy(SITE.read_text()), 'unexpected proxy change')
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
            print('OFFERS_RESTORING', str(error) if type(error) is RuntimeError else type(error).__name__, flush=True)
            activate(backup, previous, '')
            print('OFFERS_RESTORED', previous.name, flush=True)
            raise
        print('OFFERS_LIVE', release.name, ORIGIN + '/admin/offers', flush=True)
        return
    services(release)
    installed(backup, 'next-')
    if mode == 'auth':
        step('auth')
        require(credentials(True), 'BOG not configured')
        oauth(key_file())
        return
    if mode == 'verify':
        step('verify')
        credentials(True)
        smoke(release, True)
        account()
        data_check(release, backup)
        print('OFFERS_VERIFIED', release.name, flush=True)
        return
    step('rollback')
    require(busy() == 0, 'UNDA is working for a client, try again in a few minutes')
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    activate(backup, previous, '')
    print('OFFERS_RESTORED', previous.name, flush=True)


if __name__ == '__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        require(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
                and socket.gethostname().split('.')[0] == 'unda-prod-01', 'run on unda-prod-01 as ubuntu with sudo')
        require(len(sys.argv) in (2, 3) and re.fullmatch('[0-9a-f]{12,40}', sys.argv[1]), 'arguments')
        mode = sys.argv[2] if len(sys.argv) == 3 else 'check'
        require(mode in ('check', 'prepare', 'keys', 'switch', 'verify', 'auth', 'rollback', 'patch', 'undo-patch'), 'arguments')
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
        print('OFFERS_STOP', phase, '|', str(error)[:160] if type(error) is RuntimeError else type(error).__name__, '| line', line, flush=True)
        sys.exit(1)
