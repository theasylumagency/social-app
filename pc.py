"""Synchronize subscription prices, cabinet, public calculator and service descriptions.
bash pc [check|p|s|v|rollback]. No migration, provider write or mode change.
"""
import fcntl
import importlib.util
import json
import shutil
import signal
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
BASE = rf.BASE = p.s.BASE = '9d10947e7352fe85b1f930f56764950b00243168'
OLD = rf.OLD = y.OLD = h.OLD = b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {'pc', 'pc.py', 'rp'}
FILES = {
    'scripts/public/policies.mjs',
    'scripts/public/prices.mjs',
    'scripts/public/prices-check.mjs',
    'src/app/cabinet/subscription.tsx',
    'src/app/sandbox/page.tsx',
    'src/application/subscriptions/catalog.mjs',
    'src/application/subscriptions/policy.ts',
    'src/lib/billing/flitt.mjs',
    'src/lib/billing/orders.ts',
    'tests/subscription-pricing.test.mts',
    'tests/checkout.integration.test.mts',
    'tests/pilot-annual.integration.test.mts',
}
PUBLIC_ASSETS = {'assets/main.js', 'assets/main.css'}
PUBLIC_CHANGED = set(p.s.PAGES) | PUBLIC_ASSETS
PRIOR = y.TOOLS | rr.st.TOOLS | rr.TOOLS | rf.TOOLS | im.TOOLS | {'x.py', 'hf.py'}
# The two database integration suites require a disposable database.
# Supply the matching unchanged unit fixtures from Git even if an earlier
# deployment omitted its tests on the server.
UNIT_FILES = {'tests/pilot-controls.test.mts', 'tests/registration-plans.test.mts'}
TESTS = sorted(set(p.TESTS) | UNIT_FILES | {'tests/subscription-pricing.test.mts'})


def out(*args):
    p.out('PRICES', *args)


def manifest(head):
    r.git('merge-base', '--is-ancestor', BASE, head)
    changed = set(r.git('diff', '--no-renames', '--name-only', '-z', BASE, head).decode().split('\0')) - {''}
    need(changed == FILES | TOOLS, 'release manifest')
    for name in changed | p.HELPERS | p.DEPLOY | PRIOR:
        path = here.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             'source drift ' + name)
    for name in FILES | UNIT_FILES:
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


def review_contracts():
    # Older pro-rated receipts cannot identify a standard price unambiguously.
    counts = r.sql("""BEGIN READ ONLY;
        SELECT count(*) FILTER (WHERE replaces IS NOT NULL),
               count(*) FILTER (WHERE next_plan IS NOT NULL AND next_plan IS DISTINCT FROM access_plan),
               count(*) FILTER (WHERE access_plan IS NOT NULL AND access_plan <> plan)
          FROM sandbox_checkouts
         WHERE state IN ('created','processing','approved')
           AND demo_expired_at IS NULL AND demo_refund_at IS NULL;
        ROLLBACK;""")
    out('UPGRADES|SCHEDULED|SWITCHED', counts)
    need(counts == '0|0|0', 'review existing plan changes before switching rates')


def public_script(save, target, script, *args):
    log = save / (script + '.log')
    try:
        with log.open('wb') as errors:
            r.app('node', target / 'scripts/public' / script, *args, err=errors, timeout=90)
    except RuntimeError:
        lines = log.read_text(errors='replace').splitlines()
        message = next((s for s in lines if re.match(r'^\w*Error(?: \[\w+\])?:', s)), '')
        raise RuntimeError(script + ': ' + (message or 'see ' + log.name)[:120]) from None


def prepare_public(save, target):
    live = p.s.public_root()
    before = p.s.files_of(live)
    work = Path(tempfile.mkdtemp(prefix='.prices.', dir=live.parent))
    stage = work / 'site'
    try:
        work.chmod(0o711)
        r.run('cp', '-a', live, stage)
        r.run('chown', '-R', 'unda:unda', stage)
        public_script(save, target, 'prices.mjs', stage, OLD / 'scripts/public/policies.mjs')
        r.run('chown', '-R', 'root:root', stage)
        r.run('chmod', '-R', 'a+rX,go-w', stage)
        after = p.s.files_of(stage)
        need(before.keys() == after.keys(), 'unexpected public files')
        changed = {name for name in before if before[name] != after[name]}
        need(changed == PUBLIC_CHANGED, 'unexpected public edits ' + str(sorted(changed ^ PUBLIC_CHANGED)))
        public_script(save, target, 'prices-check.mjs', stage)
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
         stage.resolve() == stage and stage.name == 'site' and stage.parent.name.startswith('.prices.')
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
    need(mode in ('check', 'p', 's', 'v', 'rollback'), 'action')
    head = r.git('rev-parse', '--verify', 'HEAD').decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ('unda-prices-' + target.name)
    active = r.working(r.WEB)
    out(active.name, '->', target.name, len(FILES), 'files')
    need(active in (OLD, target) and target != OLD, 'active release changed')
    baseline = r.BACKUPS / ('unda-editorial-' + OLD.name)
    need(baseline.resolve() == baseline and baseline.is_dir() and baseline.stat().st_uid == 0
         and not baseline.stat().st_mode & 0o077 and (baseline / 'commit').read_text() == BASE,
         'baseline checkpoint')
    y.TOOLS = PRIOR | TOOLS
    y.FILES, y.out, rf.out = FILES | UNIT_FILES, out, out
    previous = settings()
    p.timers(active)
    need(im.migrated(), 'channels schema missing')
    rf.worker(active)
    r.validate(OLD)
    operator_check(active)
    p.v.check_sources(OLD, sorted(FILES))
    for name in (set(TESTS) - FILES - UNIT_FILES) | {'scripts/reel-worker.mts'}:
        need((OLD / name).is_file() and (OLD / name).read_bytes() == r.blob(BASE, name), 'baseline drift ' + name)
    if active == target:
        check_stage(save, head, target, True)
        if mode == 'rollback':
            return coordinated_switch(save, head, target, False, previous)
        verify_public(save, True)
        x.probes(True)
        out('VERIFIED', target.name, 'CABINET_OK BETA_OK WORKERS_OK')
        return
    need(mode not in ('rollback', 'v'), 'inactive patch')
    r.services(OLD)
    review_contracts()
    out('PREFLIGHT_OK')
    if mode == 'check':
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), 'missing checkpoint')
        r.TESTS = TESTS
        r.stage(OLD, target, save, head, sorted(FILES | UNIT_FILES), app_only=True)
        m.snapshot_workers(save, target)
    check_stage(save, head, target, False)
    if not (save / 'public.json').exists():
        prepare_public(save, target)
    verify_public(save, False)
    out('PREPARED', target.name)
    if mode == 's':
        p.g.ready()
        rf.idle()
        im.backup(save, True)
        p.v.check_sources(OLD, sorted(FILES))
        operator_check(OLD)
        need(settings() == previous, 'configuration changed during build')
        review_contracts()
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
