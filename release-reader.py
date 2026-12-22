"""UNDA free-research UI only. Run in a reviewed checkout on unda-prod-01.
sudo python3 -I release-reader.py <12+ hex SHA> [check|prepare|switch|deploy|verify|rollback]
Only switch, deploy and rollback change the active app. No database or proxy changes.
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

BASE = 'b7897fb90b35f86c59110653daf04dde780a3550'
PRIOR_READERS = (
    '2cf96a8f0d760cb8f27a3036f42dc734c2cc0e84',
    'af0234b71c1882224d472266aea4d95e10421bc0',
    '51db8e7facb6bdb02de69e040f26cc950b1c2893',
)
SCRIPT = Path(__file__).resolve()
ROOT = Path('/srv/unda/releases')
BACKUPS = Path('/var/backups')
WEB = Path('/etc/systemd/system/unda-accounts.service')
JOB = WEB.with_name('unda-strategy.service')
ORIGIN = 'https://app.unda.pro'
# The running cabinet/frame.tsx includes a separate accounting overlay.
# Never import it or other unrelated paths from the Social checkout.
UPDATED = {'src/app/cabinet/theme.tsx', 'src/app/research/controls.tsx',
           'src/app/research/page.tsx', 'src/app/research/study-view.tsx',
           'tests/research-report.test.mts'}
ADDED = {'src/app/cabinet/report-dock.css', 'src/app/cabinet/report-dock.tsx',
         'src/app/research/report-brief.tsx', 'src/app/research/report-frame.tsx',
         'src/app/research/report-reader.css'}
TESTS = ['tests/' + name + '.test.mts' for name in
         ('research-report', 'study-screen', 'study-preview-ui', 'cabinet-research-studio-ui')]


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args, cwd='/', out=subprocess.PIPE, timeout=60):
    p = subprocess.run(args, cwd=cwd, stdout=out, stderr=subprocess.STDOUT if out != subprocess.PIPE
                       else subprocess.PIPE, timeout=timeout)
    require(not p.returncode, f'{args[0]} failed ({p.returncode})')
    return p.stdout


def git(*args):
    return run('sudo', '-Hu', 'ubuntu', 'git', '-C', SCRIPT.parent, *args)


def working(unit):
    return Path(run('systemctl', 'show', '-p', 'WorkingDirectory', '--value', unit.name).decode().strip())


def validate(folder):
    require(folder.parent == ROOT and re.fullmatch('[0-9a-f]{12}', folder.name)
            and folder.resolve() == folder and folder.stat().st_uid == 0
            and (folder / '.next/BUILD_ID').is_file(), 'unexpected release')


def services(expected):
    validate(expected)
    for unit in (JOB, WEB):
        require(unit.is_file() and not unit.is_symlink() and working(unit) == expected,
                'working directory changed: ' + unit.name)
    require(run('systemctl', 'show', '-p', 'ActiveState', '--value', JOB.name).strip() == b'inactive',
            'strategy task running')
    for name in (WEB.name, 'unda-strategy.timer', 'unda-bank-v2.socket'):
        run('systemctl', 'is-active', '--quiet', name)


def probe(path, field='http_code'):
    return run('curl', '-q', '--noproxy', '*', '--resolve', 'app.unda.pro:443:127.0.0.1',
               '--max-time', '8', '-s', '-o', '/dev/null', '-w', '%{' + field + '}', ORIGIN + path).decode()


def smoke(directory, reader):
    services(directory)
    for page in ('/login', '/register', '/account-mark.svg'):
        require(probe(page) == '200', 'unavailable ' + page)
    for page, target in (('/research', '/register?next='), ('/cabinet', '/login?next=')):
        require(probe(page, 'redirect_url').startswith(ORIGIN + target), 'access check ' + page)
    if (directory / 'src/app/accounting').is_dir():
        require(probe('/accounting') == '307', 'accounting redirect')
    if reader:
        css = next((p for p in (directory / '.next/static').rglob('*.css') if b'.fs-reader' in p.read_bytes()), None)
        require(css and probe('/_next/' + str(css.relative_to(directory / '.next'))) == '200', 'reader stylesheet')


def check_sources(directory, commit):
    files = set(git('diff', '--no-renames', '--name-only', BASE, commit, '--').decode().splitlines())
    require(files == UPDATED | ADDED | {SCRIPT.name}, 'review changed file list')
    base = next((sha for sha in PRIOR_READERS if directory.name == sha[:12]), BASE)
    upgrading = base != BASE
    for name in (UPDATED | ADDED if upgrading else UPDATED):
        path = directory / name
        require(path.is_file() and path.resolve() == path and path.read_bytes() == git('cat-file', 'blob', base + ':' + name),
                'live source differs: ' + name)
    if not upgrading:
        for name in ADDED:
            require(not os.path.lexists(directory / name), 'unexpected live file: ' + name)
    for name in UPDATED | ADDED:
        require(git('ls-tree', commit, '--', name).startswith(b'100644 blob '), 'review file type: ' + name)


def stage(previous, release, backup, commit):
    checkpoint = Path(tempfile.mkdtemp(prefix='unda-reader.', dir=backup.parent))
    print('READER_STAGE', checkpoint, flush=True)
    (checkpoint / 'previous').write_text(str(previous))
    (checkpoint / 'commit').write_text(commit)
    for unit in (JOB, WEB):
        data = unit.read_text()
        require('WorkingDirectory=' + str(previous) in data, 'unit path')
        (checkpoint / unit.name).write_text(data)
        (checkpoint / ('next-' + unit.name)).write_text(data.replace(str(previous), str(release)))

    deps = previous / 'node_modules'
    require(deps.is_dir() and not deps.is_symlink(), 'dependencies')
    require(not run('find', previous, '(', '-name', 'node_modules', '-o', '-name', '.next', ')',
                    '-prune', '-o', '!', '-type', 'f', '!', '-type', 'd', '-print', '-quit'), 'source contains links')
    tmp = Path(tempfile.mkdtemp(prefix='reader.', dir=ROOT))
    try:
        shutil.copytree(previous, tmp, dirs_exist_ok=True, ignore=shutil.ignore_patterns(
            'node_modules', '.next', 'next-env.d.ts', 'tsconfig.tsbuildinfo', '.env*', '.git'))
        for name in UPDATED | ADDED:
            (tmp / name).write_bytes(git('cat-file', 'blob', commit + ':' + name))
        run('cp', '-a', '--reflink=auto', deps, tmp / 'node_modules', timeout=180)
        run('chown', '-R', 'unda:unda', tmp)
        for step, args in [('TEST', ['node', '--import', 'tsx', '--test', '--test-concurrency=2', *TESTS]),
                           ('BUILD', ['npm', 'run', 'build'])]:
            print('READER_' + step, flush=True)
            with (checkpoint / (step + '.log')).open('wb') as log:
                run('sudo', '-Hu', 'unda', 'env', '-i', 'USER=unda', 'LOGNAME=unda', 'LANG=C.UTF-8',
                    'HOME=' + pwd.getpwnam('unda').pw_dir, 'PATH=' + os.environ['PATH'],
                    'NEXT_TELEMETRY_DISABLED=1', *args, cwd=tmp, out=log, timeout=480)
        for name in ('.next/BUILD_ID', '.next/server/app/research/page.js', '.next/server/app/research/action/route.js'):
            require((tmp / name).is_file(), 'missing ' + name)
        require(any(b'.fs-reader' in p.read_bytes() for p in (tmp / '.next/static').rglob('*.css')), 'missing reader CSS')
        cache = tmp / '.next/cache'
        cache.mkdir(exist_ok=True)
        run('chown', '-R', 'root:unda', tmp)
        run('chmod', '-R', 'g+rX,go-w', tmp)
        run('chown', '-R', 'unda:unda', cache)
        for name in UPDATED | ADDED:
            require((tmp / name).read_bytes() == git('cat-file', 'blob', commit + ':' + name), 'build changed ' + name)
        for name in ('src/app/cabinet/frame.tsx', 'src/app/cabinet/palette.css', 'package.json', 'package-lock.json'):
            require((tmp / name).read_bytes() == (previous / name).read_bytes(), 'overlay changed ' + name)
        services(previous)
        tmp.rename(release)
        checkpoint.rename(backup)
    finally:
        if tmp.is_dir():
            shutil.rmtree(tmp)
    print('READER_PREPARED', release.name, flush=True)


def install(unit, data):
    st = unit.stat()
    fd, name = tempfile.mkstemp(prefix='.unda-reader.', dir=unit.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            os.fchown(fd, st.st_uid, st.st_gid)
            os.fchmod(fd, st.st_mode & 0o777)
            f.flush()
            os.fsync(fd)
        os.replace(name, unit)
    finally:
        Path(name).unlink(missing_ok=True)


def activate(backup, directory, prefix):
    for unit in (JOB, WEB):
        install(unit, (backup / (prefix + unit.name)).read_bytes())
    run('systemctl', 'daemon-reload')
    run('systemctl', 'restart', WEB.name)
    for _ in range(25):
        try:
            if probe('/login') == '200':
                break
        except RuntimeError:
            pass
        time.sleep(1)
    smoke(directory, bool(prefix))


def execute(mode, sha):
    commit = git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(sha) and SCRIPT.read_bytes() == git('cat-file', 'blob', commit + ':' + SCRIPT.name),
            'reviewed commit required')
    release = ROOT / commit[:12]
    backup = BACKUPS / ('unda-reader-' + release.name)
    active = working(WEB)
    print('READER_ACTIVE', active, flush=True)
    if mode in ('check', 'prepare', 'deploy'):
        services(active)
        require(not os.path.lexists(release) and not os.path.lexists(backup), 'release already staged')
        check_sources(active, commit)
        smoke(active, False)
        print('READER_CHECK_OK', flush=True)
        if mode == 'check':
            return
        stage(active, release, backup, commit)
        if mode == 'prepare':
            return

    require(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid == 0
            and (backup / 'commit').read_text() == commit, 'checkpoint')
    previous = Path((backup / 'previous').read_text())
    validate(previous)
    validate(release)
    switching = mode in ('switch', 'deploy')
    expected = previous if switching else release
    services(expected)
    for unit in (JOB, WEB):
        name = unit.name if switching else 'next-' + unit.name
        require((backup / name).read_bytes() == unit.read_bytes(), 'configuration changed')
    if mode == 'verify':
        smoke(release, True)
        print('READER_VERIFIED', release.name)
        return
    if switching:
        check_sources(previous, commit)
        require(not run('find', release, '-path', release / '.next/cache', '-prune', '-o',
                        '!', '-user', 'root', '-print', '-quit'), 'staged ownership')
    services(expected)
    # Keep the switch and any necessary recovery together if the console disconnects.
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    if switching:
        print('READER_SWITCH', release.name, flush=True)
        try:
            activate(backup, release, 'next-')
        except BaseException:
            activate(backup, previous, '')
            print('READER_RESTORED', previous.name, flush=True)
            raise
        print('READER_LIVE', release.name, flush=True)
    else:
        activate(backup, previous, '')
        print('READER_RESTORED', previous.name, flush=True)


if __name__ == '__main__':
    try:
        os.umask(0o077)
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        require(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
                and socket.gethostname().split('.')[0] == 'unda-prod-01', 'host')
        mode = sys.argv[2] if len(sys.argv) == 3 else 'check'
        require(len(sys.argv) in (2, 3) and re.fullmatch('[0-9a-f]{12,40}', sys.argv[1])
                and mode in ('check', 'prepare', 'switch', 'deploy', 'verify', 'rollback'), 'arguments')
        with open('/run/lock/unda-public.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            execute(mode, sys.argv[1])
    except Exception as error:
        tb = error.__traceback__
        while tb.tb_next:
            tb = tb.tb_next
        print('READER_STOP', str(error) if type(error) == RuntimeError else type(error).__name__, 'line', tb.tb_lineno)
        sys.exit(1)
