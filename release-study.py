"""Release the short free study together with the public pages that describe it.
Run as ubuntu on unda-prod-01, from a clean checkout of the reviewed commit:

    sudo python3 -I release-study.py <12+ hex SHA> check      # reads only
    sudo python3 -I release-study.py <12+ hex SHA> prepare    # tests and build beside the live app
    sudo python3 -I release-study.py <12+ hex SHA> switch     # backup, migration, app, public pages
    sudo python3 -I release-study.py <12+ hex SHA> verify     # reads only
    sudo python3 -I release-study.py <12+ hex SHA> rollback   # previous app and previous pages

Only switch and rollback change anything a visitor can see. If a step of the
switch fails, the previous app and pages come back by themselves. The additive
migration stays after a rollback. The previous version works with it.
No proxy, credential, payment or model setting changes. Nothing is sent to a model.
"""
import ctypes
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import socket
import sys
import tempfile
import time

BASE = '3ee034afd58af4108acc12773b770070ffd42a58'
MIGRATION = '0038_short_study.sql'
SCRIPT = Path(__file__).resolve()
# The installed release procedure, unchanged: ux.py -> graphite.py -> release-offers.py.
HELPERS = [SCRIPT.with_name(name) for name in ('ux.py', 'graphite.py', 'release-offers.py')]
PUBLIC_CONF = Path('/etc/nginx/sites-enabled/unda-public')
PUBLIC_ROOT = re.compile(r'(?m)^[ \t]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[ \t]*$')
PAGES = {'index.html': '', 'social/index.html': 'social', 'terms/index.html': 'terms',
         'privacy/index.html': 'privacy', 'refunds/index.html': 'refunds'}
RULE = 'გარანტია ერთ ბრენდზე ერთხელ მოქმედებს'
# Not needed on the server. package.json there belongs to the server.
LOCAL = {'.env.example', 'package.json', SCRIPT.name}
ALLOWED = re.compile(r'(?:src|tests|scripts|db/migrations)/[a-zA-Z0-9./_()\[\]-]+')
# No integration suite is listed: those need a disposable database.
TESTS = ['tests/' + name for name in (
    'short-study.test.mts', 'study-intake.test.mts', 'study-screen.test.mts', 'research-report.test.mts', 'free-study.test.mts',
    'auth-emails.test.mts', 'briefing.test.mts', 'brand-overview.test.mts', 'admin-console.test.mts', 'model-runtime.test.mts',
    'price-capture.test.mts', 'assortment.test.mts', 'buyer-prices.test.mts', 'social-strategy.test.mts', 'brand-discovery.test.mts',
    'registration-plans.test.mts', 'offer-ui.test.mts',
    'public-launch.test.mjs', 'public-short-study.test.mjs', 'google-privacy.test.mjs')]
FIXTURES = ['tests/' + name for name in (
    'brand-discovery-fixture.ts', 'social-strategy-fixture.ts', 'weekly-planning-fixture.ts', 'weekly-posts-fixture.ts',
    'weekly-preparation-fixture.ts', 'creative-fixture.ts')]

spec = importlib.util.spec_from_file_location('ux_release', HELPERS[0])
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
g, r = u.g, u.g.r
require = r.require


def say(*args, **kw):
    print(re.sub(r'^(?:OFFERS|UI)\b|^(?:OFFERS|UI)(?=_)', 'STUDY', str(args[0])), *args[1:], **{'flush': True, **kw})


u.print = g.print = r.print = say
r.MIGRATION = MIGRATION
r.TESTS = TESTS


def migrated():
    names = r.sql('SELECT name FROM schema_migrations;').splitlines()
    require('0037_personal_offers.sql' in names, 'an earlier migration is missing')
    require(not [x for x in names if x.startswith('0038') and x != MIGRATION], 'another migration 0038')
    count = int(r.sql("""SELECT (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relname='brand_claims' AND relkind='r')
        + (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='model_usage' AND column_name='search_calls');"""))
    require(count == (2 if MIGRATION in names else 0), 'migration 0038 is incomplete')
    return count == 2


r.migrated = migrated


def changed(commit):
    """Every file to install, after checking that the commit holds nothing else."""
    require(r.git('rev-parse', '--is-shallow-repository').strip() == b'false',
            'the checkout has no history, run: git fetch --unshallow')
    r.git('merge-base', '--is-ancestor', BASE, commit)
    require(not r.git('diff', '--no-renames', '--diff-filter=DT', '--name-only', BASE, commit), 'a file was removed')
    names = [x for x in r.git('diff', '--no-renames', '--name-only', '-z', BASE, commit).decode().split('\0') if x]
    files = []
    for name in names:
        if name in LOCAL or name.startswith(('docs/', 'evals/')) or '/' not in name and name.endswith('.sh') or name == 'tests/footer_test.py':
            continue
        require(ALLOWED.fullmatch(name) and '..' not in Path(name).parts and name not in r.HOST_OWNED, 'review path ' + name)
        require(r.git('--literal-pathspecs', 'ls-tree', commit, '--', name).startswith(b'100644 blob '), 'review file type ' + name)
        files.append(name)
    require([x for x in files if x.startswith('db/')] == ['db/migrations/' + MIGRATION], 'review migrations')
    before, after = (json.loads(r.blob(x, 'package.json')) for x in (BASE, commit))
    require(all(before.get(k) == after.get(k) for k in ('dependencies', 'devDependencies', 'overrides'))
            and r.blob(BASE, 'package-lock.json') == r.blob(commit, 'package-lock.json'), 'dependencies changed')
    return sorted({*files, *TESTS, *FIXTURES})


def no_drift(folder, files):
    """The live source must be the version this work started from."""
    old = set(r.git('ls-tree', '-r', '--name-only', '-z', BASE).decode().split('\0'))
    drift = []
    for name in files:
        # Tests and page tools are replaced as a whole and never run for a visitor.
        if not name.startswith('src/') and name != 'scripts/public/policies.mjs':
            continue
        path = folder / name
        same = path.is_file() and not path.is_symlink() and path.read_bytes() == r.blob(BASE, name) if name in old else not os.path.lexists(path)
        if not same:
            drift.append(name)
            say('STUDY_DRIFT', name)
    require(not drift, f'{len(drift)} live files differ from {BASE[:12]}')


def files_of(root):
    require(not r.run('find', root, '!', '-type', 'f', '!', '-type', 'd', '-print', '-quit'), 'the public directory contains links')
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()}


def public_root():
    require(PUBLIC_CONF.is_file() and not PUBLIC_CONF.is_symlink(), 'public site configuration')
    found = PUBLIC_ROOT.findall(PUBLIC_CONF.read_text())
    require(len(found) == 1, 'public site directory')
    live = Path(found[0])
    require(live.is_dir() and live.resolve() == live and live.stat().st_uid == 0, 'public site directory')
    return live


def probe_public(root):
    """What a visitor receives must be exactly the files in this directory."""
    for page, route in PAGES.items():
        body = r.run('curl', '-q', '--noproxy', '*', '--resolve', 'unda.pro:443:127.0.0.1', '--max-time', '8', '-fsS', 'https://unda.pro/' + route)
        require(body == (root / page).read_bytes(), 'public page differs /' + route)


def stage_public(commit):
    """New pages in a private copy next to the live directory. Nothing is published here."""
    live = public_root()
    before = files_of(live)
    require(set(PAGES) == {x for x in before if x.endswith('.html')}, 'unexpected set of public pages')
    work = Path(tempfile.mkdtemp(prefix='.study.', dir=live.parent))
    try:
        work.chmod(0o711)
        stage, tools = work / 'site', work / 'tools'
        tools.mkdir()
        for name in r.git('ls-tree', '--name-only', '-z', commit, '--', 'scripts/public/').decode().split('\0'):
            if name:
                (tools / Path(name).name).write_bytes(r.blob(commit, name))
        r.run('chmod', '-R', 'a+rX', tools)
        r.run('cp', '-a', live, stage)
        r.run('chown', '-R', 'unda:unda', stage)
        r.app('node', tools / 'launch.mjs', stage)
        r.run('chown', '-R', 'root:root', stage)
        r.run('chmod', '-R', 'a+rX,go-w', stage)
        shutil.rmtree(tools)
        after = files_of(stage)
        require(set(before) == set(after) and {x for x in after if before[x] != after[x]} == set(PAGES), 'unexpected change of the public pages')
        for page in PAGES:
            text = (stage / page).read_text()
            require('მიიღებთ პირველად დიაგნოსტიკას' not in text and 'პირველი კვირის გეგმაში ნახავ' not in text, 'an old promise remains in ' + page)
        require(RULE in (stage / 'refunds/index.html').read_text(), 'the guarantee rule is missing')
        require(files_of(live) == before, 'the public pages changed meanwhile')
        return {'live': str(live), 'stage': str(stage), 'before': before, 'after': after}
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise


def exchange(record):
    """Both directories change places in one step, so no visitor gets a mixture."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(record['live']), -100, os.fsencode(record['stage']), 2):
        raise RuntimeError('public directory exchange, error ' + str(ctypes.get_errno()))


def data_check(release, backup):
    r.data_check(release, backup)
    u.smoke(release)
    p = r.node(release, '--import', 'tsx', 'scripts/check-study.mts', timeout=90, log=-1)
    line = re.search(rb'^STUDY_DATA_OK \d+ reports, \d+ sites already studied$', p.stdout, re.MULTILINE)
    if p.returncode or not line:
        m = re.search(rb'^STUDY_DATA_FAILED ([a-z]+)$', p.stderr or b'', re.MULTILINE)
        raise RuntimeError('free study data check ' + (m[1].decode() if m else 'failed'))
    say(line[0].decode())


def new_app():
    for page in ('/refunds', '/terms'):
        require(RULE in g.asset(page).decode(), 'the app shows the old text at ' + page)
    require(r.probe('/research/action', 'redirect_url', '-d', 'action=intake', '-H', 'Origin: ' + r.ORIGIN).startswith(r.ORIGIN + '/login?next='),
            'the study form')


def secret():
    # The claims are digests keyed with the account secret. Only its length is looked at.
    require(len(r.environment().get('BETTER_AUTH_SECRET', '')) >= 32, 'the account secret is missing or short')


def dates(commit):
    text = r.blob(commit, 'scripts/public/policies.mjs').decode()
    shown = sorted(set(re.findall(r'განახლებულია (2026 წლის \d{1,2} [ა-ჰ]+)ს\.', text)))
    say('STUDY_POLICY_DATE', ', '.join(shown), '| today', time.strftime('%Y-%m-%d', time.gmtime(time.time() + 4 * 3600)))


def host_unchanged(backup, prefix):
    for key, path in r.LIVE.items():
        require((backup / (prefix + key)).read_bytes() == path.read_bytes(), 'host drift ' + key)


def change(backup, current, target, record, undo):
    """The app first, then the pages that promise it. Any failure returns both."""
    say('STUDY_SWITCH', current.name, '->', target.name)
    wanted, original = (record['before'], record['after']) if undo else (record['after'], record['before'])
    live, swapped = Path(record['live']), False
    # Keep the switch and any recovery together if the console disconnects.
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        g.restart(backup, target, not undo)
        if not undo:
            new_app()
        require(files_of(live) == original, 'the public pages changed meanwhile')
        exchange(record)
        swapped = True
        require(files_of(live) == wanted, 'public pages')
        probe_public(live)
    except BaseException as error:
        say('STUDY_RESTORING', str(error)[:160] if type(error) is RuntimeError else type(error).__name__)
        try:
            if swapped:
                exchange(record)
                probe_public(live)
        finally:
            g.restart(backup, current, undo)
        say('STUDY_RESTORED', current.name)
        raise
    say('STUDY_PUBLIC_OK', len(PAGES), 'pages')
    say('STUDY_LIVE', target.name)


def execute(mode, prefix):
    commit = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(prefix), 'the checkout is at another commit')
    for file in (SCRIPT, *HELPERS):
        require(file.read_bytes() == r.blob(commit, file.name), 'local script changed ' + file.name)
    files = changed(commit)
    release, current = r.ROOT / commit[:12], r.working(r.WEB)
    backup = r.BACKUPS / ('unda-study-' + release.name)
    say('STUDY_ACTIVE', current.name, 'BUILD', release.name)
    g.inspect_site(current, True)

    if mode in ('check', 'prepare'):
        require(not os.path.lexists(release) and not os.path.lexists(backup), 'this commit is already prepared')
        no_drift(current, files)
        secret()
        r.connection(current)
        say('STUDY_MIGRATION', 'already applied' if migrated() else 'pending')
        probe_public(public_root())
        shutil.rmtree(Path(stage_public(commit)['stage']).parent)
        dates(commit)
        say('STUDY_WORK_IN_PROGRESS', r.busy())
        say('STUDY_CHECK_OK', len(files), 'files,', len(PAGES), 'public pages')
        if mode == 'prepare':
            r.stage(current, release, backup, commit, files, app_only=True)
        return

    require(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid == 0
            and (backup / 'commit').read_text() == commit, 'run prepare first')
    previous = Path((backup / 'previous').read_text())
    r.validate(previous)
    r.validate(release)
    saved = backup / 'public.json'

    if mode == 'switch':
        require(current == previous, 'another release was installed')
        no_drift(previous, files)
        for name in files:
            require((release / name).read_bytes() == r.blob(commit, name), 'prepared file changed ' + name)
        host_unchanged(backup, '')
        secret()
        # A restart would cut off a study or a plan that is being written right now.
        g.ready()
        probe_public(public_root())
        r.migrate(release, backup)
        data_check(release, backup)
        record = stage_public(commit)
        # A copy outside the web directory, whatever happens to the exchanged one.
        copy = Path(tempfile.mkdtemp(prefix='public.', dir=backup)) / 'site'
        r.run('cp', '-a', record['live'], copy)
        require(files_of(copy) == record['before'], 'copy of the public pages')
        saved.write_text(json.dumps(record))
        g.ready()
        change(backup, current, release, record, False)
        return

    require(current == release, 'this release is not active')
    record = json.loads(saved.read_text())
    require(public_root() == Path(record['live']) and files_of(Path(record['live'])) == record['after'],
            'the public pages were changed after this release')
    host_unchanged(backup, 'next-')
    if mode == 'verify':
        new_app()
        probe_public(Path(record['live']))
        require(migrated(), 'migration')
        data_check(release, backup)
        say('STUDY_VERIFIED', release.name)
        return
    require(files_of(Path(record['stage'])) == record['before'], 'the saved public pages changed')
    g.ready()
    change(backup, current, previous, record, True)


if __name__ == '__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        require(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
                and socket.gethostname().split('.')[0] == 'unda-prod-01', 'run on unda-prod-01 as ubuntu with sudo')
        require(len(sys.argv) in (2, 3) and re.fullmatch('[0-9a-f]{12,40}', sys.argv[1]), 'commit required')
        action = sys.argv[2] if len(sys.argv) == 3 else 'check'
        require(action in ('check', 'prepare', 'switch', 'verify', 'rollback'), 'unknown action')
        with open('/run/lock/unda-public.lock', 'a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise RuntimeError('another release is running') from None
            execute(action, sys.argv[1])
    except Exception as error:
        print('STUDY_STOP', str(error)[:200] if type(error) is RuntimeError else type(error).__name__, flush=True)
        sys.exit(1)
