"""Run sudo python3 -I ux.py <commit prefix> [check|ship|verify|rollback].
Reuses the installed cabinet release procedure. Database checks are read-only.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import socket
import sys

BASE = 'af5ef845a43fe25185d5293521f31049eadd6c78'
INITIAL = '760a68f8be2e524156f3109802cac3cd3d3b1cbb'
REVIEW = '0ff4171d0f165d2ea22b3bbc841044ba369a9aaa'
SCRIPT = Path(__file__).resolve()
HELPER = SCRIPT.with_name('graphite.py')
spec = importlib.util.spec_from_file_location('cabinet_release', HELPER)
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
r, require = g.r, g.require
EXISTING = {
    'src/application/brand-discovery/advance.ts',
    'src/infrastructure/web/website-discovery.ts',
    'src/lib/brand/free-research.ts',
    'src/app/(auth)/auth-form.tsx',
    'src/app/account/page.tsx',
    'src/app/cabinet/actions.tsx',
    'src/app/cabinet/dock-links.ts',
    'src/app/cabinet/overview.tsx',
    'src/app/cabinet/page.tsx',
    'src/app/cabinet/report-dock.css',
    'src/app/cabinet/report-dock.tsx',
    'src/app/research/action/route.ts',
    'src/app/research/controls.tsx',
    'src/app/research/page.tsx',
    'src/app/research/study-view.tsx',
    'src/infrastructure/models/brand-reasoning.ts',
    'src/infrastructure/postgres/model-usage-store.ts',
    'src/lib/auth/email-messages.ts',
    'src/lib/auth/entry.ts',
    'src/lib/brand/access.ts',
    'src/lib/brand/study-preview.ts',
    'src/lib/preview/website.ts',
}
NEW = {
    'src/application/brand-discovery/source-notes.ts',
    'scripts/check-briefing.mts',
    'src/app/cabinet/briefing.css',
    'src/app/cabinet/briefing.tsx',
    'src/app/research/intake.css',
    'src/infrastructure/postgres/cabinet-briefing-store.ts',
    'src/lib/brand/study-intake.ts',
    'src/worker/study-intake.ts',
}
TESTS = {
    'tests/brand-discovery.test.mts',
    'tests/price-capture.test.mts',
    'tests/auth-emails.test.mts',
    'tests/brand-overview.test.mts',
    'tests/briefing.test.mts',
    'tests/cabinet-entry.test.mts',
    'tests/cabinet-portrait.test.mts',
    'tests/cabinet-site-benefit.test.mts',
    'tests/free-study.test.mts',
    'tests/model-runtime.test.mts',
    'tests/overview-graphite.test.mts',
    'tests/registration-plans.test.mts',
    'tests/research-report.test.mts',
    'tests/study-intake.test.mts',
    'tests/study-preview-ui.test.mts',
    'tests/study-preview.test.mts',
    'tests/study-screen.test.mts',
}
UNCHANGED = {'tests/study-preview.test.mts', 'tests/free-study.test.mts',
             'tests/cabinet-site-benefit.test.mts', 'tests/model-runtime.test.mts'}
FILES = EXISTING | NEW | TESTS
DEV = {SCRIPT.name, 'tests/auth.integration.test.mts', 'README.md', 'docs/UNDA-Social-UX.md'}


def smoke(folder):
    p = r.node(folder, '--import', 'tsx', 'scripts/check-briefing.mts', timeout=75, log=-1)
    if p.returncode or b'BRIEFING_OK' not in p.stdout:
        m = re.search(rb'^BRIEFING_FAILED ([a-z]+)$', p.stderr or b'', re.MULTILINE)
        raise RuntimeError('briefing read check ' + (m.group(1).decode() if m else 'failed'))
    print('BRIEFING_OK', flush=True)


def no_drift(folder):
    # The first UX rollout introduced the intake files. Accept its exact
    # checked versions as well as the original graphite baseline.
    initial = folder.name == INITIAL[:12]
    previous = INITIAL if initial else REVIEW if folder.name == REVIEW[:12] else BASE
    added = {'src/application/brand-discovery/source-notes.ts'} if initial else set() if previous == REVIEW else NEW
    for name in (EXISTING | NEW) - added:
        path = folder / name
        require(not path.is_symlink() and path.is_file() and path.read_bytes() == r.blob(previous, name),
                'installed source differs ' + name)
    for name in added:
        require(not os.path.lexists(folder / name), 'existing file ' + name)


def execute(mode, prefix):
    commit = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(prefix), 'unexpected HEAD')
    for file in (SCRIPT, HELPER, g.HELPER):
        require(file.read_bytes() == r.blob(commit, file.name), 'local script changed')
    r.git('merge-base', '--is-ancestor', BASE, commit)
    require(set(r.git('diff', '--name-only', BASE, commit).decode().splitlines()) == (FILES - UNCHANGED) | DEV,
            'unexpected files')
    release, current = r.ROOT / commit[:12], r.working(r.WEB)
    backup = r.BACKUPS / ('unda-ux-' + release.name)
    undo = mode == 'rollback'
    print('UI_ACTIVE', current.name, 'BUILD', release.name, flush=True)
    g.inspect_site(current, True)
    if mode == 'verify' or (mode == 'ship' and current == release):
        require(current == release, 'release inactive')
        smoke(release)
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
        css = b' '.join(f.read_bytes() for f in (release / '.next/static').rglob('*.css'))
        require(all(marker in css for marker in (b'.ov-graphite', b'.fs-intake', b'.ub-brief')), 'missing styles')
        smoke(release)
    for key, path in r.LIVE.items():
        require((backup / (('next-' if undo else '') + key)).read_bytes() == path.read_bytes(), 'host drift ' + key)
    r.services(current)
    g.ready()
    g.activate(backup, current, previous if undo else release, undo)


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
