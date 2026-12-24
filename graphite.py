"""UNDA cabinet UI release, layered on the installed app and server-specific modules.

sudo python3 -I graphite.py <12+ hex commit prefix> [check|ship|verify|rollback]
Use a reviewed checkout on the UNDA host. Only ship and rollback switch units.
No migrations, credential changes, background job triggers, or nginx changes.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import signal
import socket
import sys
import time

BASE = '1854a9e005262bb8624d53c913f920e50fbbf9cd'
SCRIPT = Path(__file__).resolve()
HELPER = SCRIPT.with_name('release-offers.py')
EXISTING = {'src/app/layout.tsx', 'src/app/cabinet/overview.tsx', 'src/app/cabinet/overview.css'}
NEW = {'src/app/graphite/' + name + '.css' for name in ('shell', 'brand', 'research', 'settings', 'admin')}
NEW.add('src/app/cabinet/overview-graphite.css')
TESTS = {'tests/overview-graphite.test.mts', 'tests/brand-overview.test.mts'}
FILES = EXISTING | NEW | TESTS
spec = importlib.util.spec_from_file_location('previous_release', HELPER)
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
require = r.require


def asset(path):
    return r.run('curl', '-q', '--noproxy', '*', '--resolve', 'app.unda.pro:443:127.0.0.1',
                 '--max-time', '8', '-fsS', r.ORIGIN + path)


def inspect_site(folder, graphite):
    r.services(folder)
    for page in ('/login', '/register', '/account-mark.svg', '/privacy', '/terms', '/refunds'):
        require(r.probe(page) == '200', 'unavailable ' + page)
    for page in ('/cabinet', '/admin', '/admin/offers', '/research'):
        target = '/register' if page == '/research' else '/login'
        require(r.probe(page, 'redirect_url').startswith(r.ORIGIN + target + '?next='), 'unexpected redirect ' + page)
    if (folder / 'src/app/accounting').is_dir():
        require(r.probe('/accounting') == '307', 'accounting redirect')
    if graphite:
        styles = set(re.findall(r'href="(/_next/static/[-a-zA-Z0-9_./]+\.css)(?:\?[^"]*)?"',
                                asset('/login').decode()))
        require(any(b'--unda-graphite:' in asset(url) for url in sorted(styles)),
                'new stylesheet not served')
    print('UI_CHECKED', folder.name, 'HTTPS routes and services', flush=True)


def no_drift(folder):
    for name in EXISTING:
        path = folder / name
        require(not path.is_symlink() and path.is_file() and path.read_bytes() == r.blob(BASE, name),
                'installed source differs ' + name)
    for name in NEW:
        require(not os.path.lexists(folder / name), 'existing file ' + name)


def ready():
    require(r.busy() == 0, 'client work in progress, retry later')
    require(r.sql("SELECT count(*) FROM personal_offers WHERE status IN ('processing','refund_pending');") == '0',
            'payment in progress, retry later')


def restart(backup, folder, graphite):
    for key in ('web', 'job'):
        dest = r.LIVE[key]
        r.install((backup / (('next-' if graphite else '') + key)).read_bytes(), dest, dest)
    r.run('systemctl', 'daemon-reload')
    r.run('systemctl', 'restart', r.WEB.name)
    for _ in range(30):
        try:
            if r.probe('/login') == '200':
                break
        except RuntimeError:
            pass
        time.sleep(1)
    inspect_site(folder, graphite)


def activate(backup, current, target, undo):
    print('UI_SWITCH', current.name, target.name, flush=True)
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        try:
            restart(backup, target, not undo)
        except BaseException:
            print('UI_RECOVERING', current.name, flush=True)
            restart(backup, current, undo)
            print('UI_RESTORED', current.name, flush=True)
            raise
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    print('UI_LIVE', target.name, flush=True)


def execute(mode, prefix):
    commit = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(prefix), 'unexpected HEAD')
    for file in (SCRIPT, HELPER):
        require(file.read_bytes() == r.blob(commit, file.name), 'local script changed')
    r.git('merge-base', '--is-ancestor', BASE, commit)
    require(set(r.git('diff', '--name-only', BASE, commit).decode().splitlines()) == FILES | {SCRIPT.name},
            'unexpected files')
    release, current = r.ROOT / commit[:12], r.working(r.WEB)
    backup = r.BACKUPS / ('unda-graphite-' + release.name)
    undo = mode == 'rollback'
    print('UI_ACTIVE', current.name, 'BUILD', release.name, flush=True)
    inspect_site(current, current == release)
    if mode == 'verify' or (mode == 'ship' and current == release):
        require(current == release, 'release inactive')
        return
    if not undo:
        no_drift(current)
        if mode == 'check':
            return
        if not os.path.lexists(backup):
            require(not os.path.lexists(release), 'release exists without checkpoint')
            r.TESTS = sorted(TESTS)
            r.stage(current, release, backup, commit, sorted(FILES), app_only=True)
    require(backup.is_dir() and not backup.is_symlink() and backup.stat().st_uid == 0
            and (backup / 'commit').read_text() == commit, 'unexpected checkpoint')
    previous = Path((backup / 'previous').read_text())
    r.validate(previous)
    r.validate(release)
    require(current == (release if undo else previous), 'another release was installed')
    if not undo:
        no_drift(previous)
        for name in FILES:
            require((release / name).read_bytes() == r.blob(commit, name), 'staged file changed ' + name)
        require(any(b'.ov-graphite' in f.read_bytes() for f in (release / '.next/static').rglob('*.css')),
                'missing graphite styles')
    for key, path in r.LIVE.items():
        require((backup / (('next-' if undo else '') + key)).read_bytes() == path.read_bytes(), 'host drift ' + key)
    r.services(current)
    ready()
    activate(backup, current, previous if undo else release, undo)


if __name__ == '__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        require(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
                and socket.gethostname().split('.')[0] == 'unda-prod-01', 'use sudo on the UNDA host')
        require(len(sys.argv) in (2, 3) and re.fullmatch('[0-9a-f]{12,40}', sys.argv[1]), 'commit required')
        action = sys.argv[2] if len(sys.argv) == 3 else 'check'
        require(action in ('check', 'ship', 'verify', 'rollback'), 'unknown action')
        with open('/run/lock/unda-public.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            execute(action, sys.argv[1])
    except Exception as error:
        print('UI_STOP', str(error)[:180] if type(error) is RuntimeError else type(error).__name__, flush=True)
        sys.exit(1)
