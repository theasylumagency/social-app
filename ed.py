"""Release the weekly editorial pilot over the live channels build.
bash ed [check|p|s|v|rollback]. No migration, provider write or mode change.
"""
import fcntl
import importlib.util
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
BASE = rf.BASE = p.s.BASE = '7153ba7cdcf78308664228fff4eb199e9e1bd39f'
OLD = rf.OLD = y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {'ed', 'ed.py'}
FILES = {
    'scripts/editorial-pilot.mts',
    'src/app/api/weekly-planning/route.ts',
    'src/app/cabinet/research-studio.tsx',
    'src/app/workspace/weekly-cadence-client.tsx',
    'src/app/workspace/weekly-planning-client.tsx',
    'src/app/workspace/weekly-posts-client.tsx',
    'src/app/workspace/weekly-posts-presentation.ts',
    'src/application/weekly-planning/posts.ts',
    'src/application/weekly-planning/team.ts',
    'src/blueprints/social/creative/team.ts',
    'src/blueprints/social/weekly-planning/channel-plan.ts',
    'src/blueprints/social/weekly-planning/post-editorial.ts',
    'src/blueprints/social/weekly-planning/posts.ts',
    'src/infrastructure/postgres/cabinet-studio-store.ts',
    'src/infrastructure/postgres/weekly-planning-store.ts',
    'src/infrastructure/postgres/weekly-posts-store.ts',
    'src/lib/brand/studio-model.ts',
    'src/worker/weekly-posts.ts',
    'tests/cabinet-studio-held.test.mts',
    'tests/creative-pilot.test.mts',
    'tests/editorial-pilot.test.mts',
    'tests/team-posts.test.mts',
    'tests/weekly-held.test.mts',
}
REPO_ONLY = {'package.json', 'docs/weekly-editorial-pilot.md'}
PRIOR = y.TOOLS | rr.st.TOOLS | rr.TOOLS | rf.TOOLS | im.TOOLS | {'x.py', 'hf.py'}
TESTS = sorted(set(p.TESTS) | {name for name in FILES if name.endswith('.test.mts')} | {
    'tests/creative-team.test.mts', 'tests/weekly-posts-ux.test.mts',
    'tests/weekly-preparation.test.mts', 'tests/weekly-posts.test.mts',
    'tests/weekly-planning.test.mts', 'tests/channel-planning.test.mts',
})


def out(*args):
    p.out('EDITORIAL', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    need(changed == FILES | TOOLS | REPO_ONLY, 'release manifest')
    for name in changed | p.HELPERS | p.DEPLOY | PRIOR:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES:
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


def main(mode):
    need(mode in ('check', 'p', 's', 'v', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-editorial-' + target.name)
    active = r.working(r.WEB)
    out(active.name, '->', target.name, len(FILES), 'files')
    need(active in (OLD, target) and target != OLD, 'active release changed')
    baseline = r.BACKUPS / ('unda-channels-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    y.TOOLS = PRIOR | TOOLS
    y.FILES, y.out, rf.out = FILES, out, out
    previous = settings()
    p.timers(active)
    need(im.migrated(), 'channels schema missing')
    # Resolve the export's table and column references without reading records.
    script = r.blob(head, 'scripts/editorial-pilot.mts').decode()
    statement = re.search(r'const query = `(SELECT [^`]+)`', script)
    need(statement and ';' not in statement[1], 'report query shape')
    r.sql('BEGIN READ ONLY; PREPARE editorial_schema AS ' + statement[1] + '; DEALLOCATE editorial_schema; ROLLBACK;')
    out('REPORT_SCHEMA_OK')
    rf.worker(active)
    r.validate(OLD)
    operator_check(active)
    p.v.check_sources(OLD, sorted(FILES))
    for name in set(TESTS) - FILES | {'scripts/reel-worker.mts'}:
        need((OLD / name).is_file() and (OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    need(not os.path.lexists(OLD / 'scripts/editorial-pilot.mts'), 'existing pilot script')
    if active == target:
        check_stage(save, head, target, True)
        if mode == 'rollback':
            return im.switch(save, head, target, False)
        x.probes(True)
        out('VERIFIED', target.name, 'CABINET_OK BETA_OK WORKERS_OK')
        return
    need(mode not in ('rollback', 'v'), 'inactive patch')
    r.services(OLD)
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = TESTS
        r.stage(OLD, target, save, head, sorted(FILES), app_only=True)
        m.snapshot_workers(save, target)
    check_stage(save, head, target, False)
    out('PREPARED', target.name)
    if mode == 's':
        p.g.ready()
        rf.idle()
        im.backup(save, True)
        p.v.check_sources(OLD, sorted(FILES))
        operator_check(OLD)
        need(settings() == previous, 'configuration changed during build')
        im.switch(save, head, target, True)
        try:
            check_stage(save, head, target, True)
            need(settings() == previous, 'runtime setting drift')
            operator_check(target)
        except BaseException:
            im.switch(save, head, target, False)
            raise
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
