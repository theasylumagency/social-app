"""Coordinated copy revision over the 27 December research and credit release.

From a clean checkout of the reviewed commit, with fe398efcdc52 in its history:
  bash ut27 manifest    verify committed source and release scope locally
  bash ut27 check       read-only server and previous-release checks
  bash ut27 t           isolated DB and unit tests plus a private public-site dry run
  bash ut27 p           isolated DB tests, unit tests, Next build and staged site
  bash ut27 s           prepare if needed, back up, switch both, verify
  bash ut27 v           repeat verification
  bash ut27 rollback    restore previous app, workers and public site

Run server steps as ubuntu on unda-prod-01. No migrations, configuration
changes, payment requests, publication or model calls. No live records
are copied into the disposable test cluster. Uses the existing coordinated
switch and recovery procedure, leaving the proxy and host overlays intact.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import socket
import sys

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("manager_release", HERE.with_name("ms.py"))
ms = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ms)
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = ms.BASE = rf.BASE = p.s.BASE = "fe398efcdc52881c988a317db361cf785f5a02c7"
OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"ut27.py", "ut27-files"}
ms.PUBLIC_CHANGED = {"social/index.html", "terms/index.html"}
PUBLIC_TOOLS = {"manager.mjs": "copy27.mjs", "manager-check.mjs": "content27-check.mjs"}
FIXTURES = {"tests/short-study-fixture.ts", "tests/brand-discovery-fixture.ts", "tests/social-strategy-fixture.ts"}
UNIT_TESTS = set(p.TESTS) | {
    "tests/manager-ui.test.mts", "tests/manager-entry.test.mts", "tests/subscription-pricing.test.mts",
    "tests/short-study.test.mts", "tests/credit-controls.test.mts", "tests/study-evidence-flow.test.mts", "tests/study-comparisons.test.mts", "tests/study-preview.test.mts", "tests/free-study.test.mts",
}
DB_TESTS = {
    "tests/study-metrics.test.mts", "tests/short-study.integration.test.mts", "tests/visual-wallet.test.mts",
    "tests/manager-credits.integration.test.mts", "tests/manager-slots.integration.test.mts",
}
run_public = ms.public_script


def out(*args):
    p.out("UT27", *args)


def public_script(save, target, script, stage, *args):
    # The site is already at the Manager version. Apply just this revision.
    return run_public(save, target, PUBLIC_TOOLS[script], stage, *args)


def manifest(head):
    r.git("merge-base", "--is-ancestor", BASE, head)
    names = r.blob(head, "ut27-files").decode().splitlines()
    files = set(names)
    need(len(names) == len(files) and all(
        p.s.ALLOWED.fullmatch(name) and name.startswith(("src/", "tests/", "scripts/public/"))
        and Path(name).as_posix() == name and ".." not in Path(name).parts and name not in r.HOST_OWNED
        for name in files), "invalid file list")
    need({"src/app/credit-guide.tsx", "scripts/public/policies.mjs",
          *("scripts/public/" + script for script in PUBLIC_TOOLS.values())} <= files,
         "missing credit guide or public changes")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", BASE, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    for name in files:
        if name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name:
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    ms.FILES = files | FIXTURES
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | TOOLS | {"brands.py", "ut27"}
    for name in y.FILES | y.TOOLS | p.HELPERS | p.DEPLOY:
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    for name in y.FILES:
        need(name not in r.HOST_OWNED and
             r.git("--literal-pathspecs", "ls-tree", head, "--", name).startswith(b"100644 blob "),
             "source mode " + name)
    out("MANIFEST_OK", head[:12], len(files), "FILES", len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def protected(path):
    need(path.resolve() == path and path.is_dir() and path.stat().st_uid == 0
         and not path.stat().st_mode & 0o077, "invalid checkpoint " + path.name)


def check_app(save, head, target, active):
    ms.check_stage(save, head, target, active)
    for route in ("research/page.js", "research/action/route.js"):
        need((target / ".next/server/app" / route).is_file(), "missing " + route)


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-ut27-" + target.name)
    tests = r.BACKUPS / ("unda-ut27-tests-" + target.name)
    if mode == "d":
        for directory, logs in ((tests, ("integration.log", "unit.log")), (save, ("test.log", "build.log"))):
            if directory.exists():
                protected(directory)
                for log in logs:
                    ms.diagnostics(directory / log)
        return

    active = r.working(r.WEB)
    out(active.name, "->", target.name)
    need(active in (OLD, target) and target != OLD, "active release changed")
    baseline = r.BACKUPS / ("unda-ut27-" + OLD.name)
    protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    ms.out = y.out = rf.out = out
    ms.public_script = public_script
    previous = ms.settings()
    p.timers(active)
    need(ms.im.migrated() and ms.migrated(), "missing schema")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    p.v.check_sources(OLD, sorted(ms.FILES))
    need((OLD / "scripts/reel-worker.mts").read_bytes() == r.blob(BASE, "scripts/reel-worker.mts"),
         "worker baseline drift")
    if active == target:
        check_app(save, head, target, True)
        ms.verify_public(save, True)
        if mode == "rollback":
            ms.coordinated_switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_PUBLIC_WORKERS_OK")
            return
        ms.x.probes(True)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    p.s.probe_public(p.s.public_root())
    out("PREFLIGHT_OK")
    if mode == "check":
        return
    tests.mkdir(mode=0o700, exist_ok=True)
    protected(tests)
    ms.test_copy(head, tests, mode == "t")
    if mode == "t":
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), "missing checkpoint")
        r.TESTS = sorted(UNIT_TESTS)
        r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        m.snapshot_workers(save, target)
    check_app(save, head, target, False)
    if not (save / "public.json").exists():
        ms.prepare_public(save, target)
    ms.verify_public(save, False)
    out("PREPARED", target.name)
    if mode == "s":
        p.g.ready()
        rf.idle()
        ms.im.backup(save, True)
        p.v.check_sources(OLD, sorted(ms.FILES))
        ms.operator_check(OLD)
        need(ms.settings() == previous, "configuration changed during build")
        ms.coordinated_switch(save, head, target, True, previous)
        out("LIVE_OK", target.name, "APP_PUBLIC_BETA_WORKERS_OK")


if __name__ == "__main__":
    try:
        need(len(sys.argv) in (1, 2), "arguments")
        mode = sys.argv[1] if len(sys.argv) == 2 else "check"
        if mode == "manifest":
            # No privilege or external service is needed for this offline check.
            r.git = lambda *args: r.run("git", "-C", HERE.parent, *args)
            manifest(r.git("rev-parse", "--verify", "HEAD").decode().strip())
            sys.exit(0)
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        need(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
             and socket.gethostname().split(".")[0] == "unda-prod-01", "server only")
        with open("/run/lock/unda-public.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            main(mode)
    except Exception as exc:
        out("STOP", str(exc)[:160] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
