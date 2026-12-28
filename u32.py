"""App-only follow-up. Live u29 cabinet, u30 public pages, no data changes.

bash u32 manifest [local-parent]  validate a frozen Git snapshot
bash u32 check | t | p            preflight, isolated tests, prepare
bash u32 s | v | d | rollback     switch, verify, diagnostics, return to u29
bash u32 a                        read-only anonymous research counts

A prepared release is bound to the exact commit, build and test logs. Ship
rechecks sources, service settings, schema, public pages and the private
checkpoint and takes a fresh database backup even after a separate prepare.
"""
import fcntl
from functools import lru_cache
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import shutil
import socket
import sys

HERE = Path(__file__).resolve()


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE.with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


u29, u30 = load("u29"), load("u30")
u28, uv = u29.u28, u29.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = "3c892113476ca8e695b74e55c072a74c6e3bf0c4"
PRIOR = u29.BASE
APP = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "f464f99b59b470b1d7b4fb86d170ff2d285b7983"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / APP[:12]
TOOLS = {"u32", "u32.py", "u32-files"}
UNIT_TESTS, DB_TESTS = set(u29.UNIT_TESTS), set(u29.DB_TESTS)
# Only immutable commit SHA + path pairs. Working files and service state
# are always read again, including during recovery.
r.blob = lru_cache(maxsize=1024)(r.blob)


def out(*args):
    p.out("U32", *args)


def manifest(head, parent=BASE):
    if parent == BASE:
        need(u30.APP == APP, "unexpected u30 application")
        r.git("merge-base", "--is-ancestor", APP, BASE)
        public = set(r.git("diff", "--no-renames", "--name-only", "-z", APP, BASE).decode().split("\0")) - {""}
        need(public == u30.TOOLS, "unexpected u30 baseline")
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u32-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and name.startswith(("src/", "tests/"))
        and Path(name).as_posix() == name and ".." not in Path(name).parts and ".env" not in name
        and name not in r.HOST_OWNED for name in files), "invalid or unsorted u32-files")
    need(any(name.startswith("src/") for name in files), "missing app changes")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    # Include prior weekly and user-upload suites. Nothing from unrelated
    # branches, production databases or model credentials is used for tests.
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name or name == "tests/strategy-council.test.mts":
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u30.TOOLS | TOOLS | {
        "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    helpers = y.TOOLS | p.HELPERS | p.DEPLOY
    if parent != BASE:
        # Local source bundles need not contain obsolete shell launchers.
        helpers = {name for name in helpers if name.endswith(".py")} | TOOLS
    for name in sorted(y.FILES | helpers):
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    entries = r.git("ls-tree", "-r", "-z", head).split(b"\0")
    regular = {entry.split(b"\t", 1)[1] for entry in entries if entry.startswith(b"100644 blob ")}
    for name in sorted(y.FILES):
        need(name not in r.HOST_OWNED and name.encode() in regular, "source mode " + name)
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def public_check():
    prior = r.BACKUPS / ("unda-u28-" + PRIOR[:12])
    live = r.BACKUPS / ("unda-u30-" + BASE[:12])
    weekly.protected(prior)
    weekly.protected(live)
    need((prior / "commit").read_text() == PRIOR, "u28 checkpoint")
    u30.verify(u29, live, json.loads((prior / "public.json").read_text()), True)


def research_idle():
    # Do not reset a lease or cancel a paid call. An expired job is resumable
    # by the application. The deployer never changes its state.
    need(r.sql("""BEGIN READ ONLY; SELECT count(*) FROM brand_discovery_sessions
        WHERE status='running' AND (lease_until IS NULL OR lease_until>now());
        SELECT count(*) FROM free_studies WHERE status='running' AND lease_until>now();
        COMMIT;""") == "0\n0", "active research lease; build retained, retry switch when idle")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u32-ready.json"
    record = dict(head=head, app=APP, public=BASE, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for f in (save / "isolated.log", save / "test.log", save / "build.log", target / ".next/BUILD_ID"):
        need(f.resolve() == f and f.is_file() and f.stat().st_uid == 0 and not f.stat().st_mode & 0o022,
             "unsafe build receipt " + f.name)
        record[f.name] = hashlib.sha256(f.read_bytes()).hexdigest()
    if create:
        with proof.open("x") as stream:
            json.dump(record, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
    need(proof.resolve() == proof and proof.is_file() and proof.stat().st_uid == 0 and
         not proof.stat().st_mode & 0o077 and json.loads(proof.read_text()) == record,
         "prepared test or build receipt changed")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "a"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u32-" + target.name)
    tests = r.BACKUPS / ("unda-u32-tests-" + target.name)
    if mode == "d":
        for directory, logs in ((tests, ("integration.log", "unit.log")), (save, ("test.log", "build.log"))):
            if directory.exists():
                weekly.protected(directory)
                for log in logs:
                    ms.diagnostics(directory / log)
        return
    active = r.working(r.WEB)
    out(active.name, "->", target.name)
    need(active in (OLD, target) and target != OLD, "active release changed")
    baseline = r.BACKUPS / ("unda-u29-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == APP, "baseline checkpoint")
    ms.out = y.out = rf.out = uv.out = u28.out = out
    uv.check_app = u28.check_stage
    previous = ms.settings()
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    if mode == "a":
        query = """SELECT concat_ws(' ',d.status,d.step,'v'||d.revision,
            'sources='||jsonb_array_length(d.payload->'sources'),
            'prices='||coalesce(jsonb_array_length(d.payload->'prices'),0),
            'local='||coalesce(jsonb_array_length(d.payload#>'{marketReview,local}'),0),'international='||coalesce(jsonb_array_length(d.payload#>'{marketReview,international}'),0),
            'author='||coalesce(d.payload#>>'{presentation,origin}','pending'),
            'blocks='||coalesce(jsonb_array_length(d.payload#>'{presentation,blocks}'),0),
            'runs='||(SELECT count(*) FROM brand_discovery_model_runs mr WHERE mr.session_id=d.id AND mr.revision=d.revision))
            FROM brand_discovery_sessions d WHERE d.brand_id=(SELECT b.id """ + u29.SCOPE + ")"
        out("RESEARCH", r.sql(query))
        return
    public_check()
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    if active == target:
        u28.check_stage(save, head, target, True)
        if mode == "rollback":
            research_idle()
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK")
            return
        uv.media_tools()
        ms.x.probes(True)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
    out("PREFLIGHT_OK")
    if mode == "check":
        return
    tests.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(tests)
    if mode == "t":
        u29.test_copy(head, tests, True)
        return
    fresh = not os.path.lexists(save)
    if fresh:
        need(not os.path.lexists(target), "missing checkpoint")
        u29.test_copy(head, tests, False)
        r.TESTS = sorted(UNIT_TESTS)
        try:
            r.app = uv.isolated
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
        weekly.protected(save)
        shutil.copyfile(tests / "integration.log", save / "isolated.log")
    u28.check_stage(save, head, target, False)
    seal(save, target, head, fresh)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        research_idle()
        u28.backup(save)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and u28.migrated(), "runtime drift")
        public_check()
        research_idle()
        uv.switch(save, head, target, True, previous)
        out("LIVE_OK", target.name, "APP_PUBLIC_BETA_WORKERS_OK")


if __name__ == "__main__":
    try:
        mode = sys.argv[1] if len(sys.argv) > 1 else "check"
        if mode == "manifest":
            need(len(sys.argv) in (2, 3), "manifest arguments")
            parent = sys.argv[2] if len(sys.argv) == 3 else BASE
            need(re.fullmatch(r"[0-9a-f]{7,40}", parent), "invalid parent")
            r.git = lambda *args: r.run("git", "-C", HERE.parent, *args)
            manifest(r.git("rev-parse", "--verify", "HEAD").decode().strip(), parent)
            sys.exit(0)
        need(len(sys.argv) <= 2, "arguments")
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
