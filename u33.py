"""UNDA connection routing. Cabinet and workers only, with no schema or data changes.

bash u33 manifest [local-parent]  compare a frozen Git snapshot
bash u33 c                        read-only configuration hints, no network or SQL
bash u33 check | t | p            preflight, isolated tests, prepare
bash u33 s | v | d | rollback     switch, verify, diagnostics, return to u32

The public site stays on u30. The prepared app is bound to its commit and
build/test receipts. A switch rechecks leases and OAuth flows and takes
a fresh backup. No credentials, authorizations or account settings change.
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
PUBLIC = "3c892113476ca8e695b74e55c072a74c6e3bf0c4"
PRIOR = u29.BASE
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "1be974e500b62021dbb1e85e06d1bf7fd2b39b1e"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u33", "u33.py", "u33-files"}
UNIT_TESTS = set(u29.UNIT_TESTS) | {
    "tests/meta-graph.test.mts", "tests/meta-pilot.test.mts", "tests/instagram.test.mts",
    "tests/zernio-client.test.mts",
}
DB_TESTS = set(u29.DB_TESTS) | {"tests/beta-auth.test.mts"}
UNIT_TESTS.add("tests/beta-pages.test.mts")
UNIT_TESTS -= DB_TESTS
# Only immutable commit SHA + path pairs. Working files and service state
# are always read again, including during recovery.
r.blob = lru_cache(maxsize=1024)(r.blob)


def out(*args):
    p.out("U33", *args)


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", PUBLIC, BASE)
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u33-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and name.startswith(("src/", "tests/"))
        and Path(name).as_posix() == name and ".." not in Path(name).parts and ".env" not in name
        and name not in r.HOST_OWNED for name in files), "invalid or unsorted u33-files")
    need(any(name.startswith("src/") for name in files), "missing app changes")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    # Include prior weekly and user-upload suites. Nothing from unrelated
    # branches, production databases or model credentials is used for tests.
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", "u32-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
                                      "tests/social-connections-fixture.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u30.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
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
    live = r.BACKUPS / ("unda-u30-" + PUBLIC[:12])
    weekly.protected(prior)
    weekly.protected(live)
    need((prior / "commit").read_text() == PRIOR, "u28 checkpoint")
    u30.verify(u29, live, json.loads((prior / "public.json").read_text()), True)


def flows_idle():
    # No offboarding or expiry writes. A pending browser authorization must be
    # able to finish under the same provider routing it was initiated with.
    need(r.sql("""BEGIN READ ONLY;
        SELECT count(*) FROM facebook_authorizations
            WHERE phase <> 'done' AND expires_at > now();
        SELECT count(*) FROM ig_trial_attempts
            WHERE created_at > now() - interval '10 minutes';
        SELECT count(*) FROM social_connection_intents
            WHERE consumed_at IS NULL AND expires_at > now()
            AND requested_channel IN ('facebook', 'instagram');
        COMMIT;""") == "0\n0\n0", "authorization pending; build retained, retry switch when idle")
    # Do not reset a lease or cancel a paid call. An expired job is resumable
    # by the application. The deployer never changes its state.
    need(r.sql("""BEGIN READ ONLY; SELECT count(*) FROM brand_discovery_sessions
        WHERE status='running' AND (lease_until IS NULL OR lease_until>now());
        SELECT count(*) FROM free_studies WHERE status='running' AND lease_until>now();
        COMMIT;""") == "0\n0", "active research lease; build retained, retry switch when idle")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u33-ready.json"
    record = dict(head=head, app=BASE, public=PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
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


def connection_flags(env):
    # Configuration hints only, never a claim that a provider granted access.
    # Use the web process settings in memory. Never emit IDs, errors from
    # parsing, hashes, keys, addresses, sizes, or the environment itself.
    number = lambda s: bool(re.fullmatch(r"[1-9][0-9]{0,31}", s))
    key = lambda s: bool(re.fullmatch(r"[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=", s))
    page = env.get("META_TRIAL_PAGE_ID", "")
    enabled = (env.get("UNDA_ACCESS_MODE") == "closed-beta"
               and env.get("META_TRIAL_ENABLED") == "true"
               and env.get("BILLING_MODE") == "flitt-sandbox"
               and env.get("SOCIAL_PUBLISHING_ENABLED", "false") == "false"
               and env.get("BETTER_AUTH_URL", "").rstrip("/") == r.ORIGIN
               and bool(env.get("META_TRIAL_OWNER_ID") and env.get("META_TRIAL_BRAND_ID"))
               and number(page) and key(env.get("META_TRIAL_KEY", ""))
               and env.get("META_TRIAL_KEY") != env.get("SOCIAL_CONNECTION_CONTEXT_KEY")
               and bool(re.fullmatch(r"[a-fA-F0-9]{32}", env.get("META_APP_SECRET", ""))))
    config = env.get("META_INSTAGRAM_CONFIG_ID")
    ig_explicit = number(config or "") and config not in (
        "1493160016340974", "1133523323058693", "1157543387094052")
    primary_default = (config is None and page == "1549294398259662"
                       and env.get("META_TRIAL_INSTAGRAM_USERNAME", "unda_pro").lower() == "unda_pro")
    zernio = (bool(env.get("ZERNIO_API_KEY", "").strip())
              and key(env.get("SOCIAL_CONNECTION_CONTEXT_KEY", "").strip())
              and env.get("ZERNIO_API_BASE_URL", "https://api.zernio.com/v2").rstrip("/") ==
              "https://api.zernio.com/v2")
    return {
        "FB_PILOT_ENV": enabled,
        "IG_PRIMARY_TEMPLATE": enabled and (primary_default or ig_explicit),
        "IG_EXPLICIT_TEMPLATE": enabled and ig_explicit,
        "IG_TRANSFER": enabled and ig_explicit and env.get("META_INSTAGRAM_TRANSFER") == "true",
        "META_EXTRA_PINS": bool(env.get("META_TRIAL_BRANDS", "").strip() not in ("", "[]")),
        "LINKEDIN_ZERNIO_ENV": zernio,
    }


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u33-" + target.name)
    tests = r.BACKUPS / ("unda-u33-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-u32-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    if mode == "c":
        out("CONFIG", json.dumps(connection_flags(r.environment()), sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = out
    uv.check_app = u28.check_stage
    # Keep all of u32's runtime checks, plus the LinkedIn side of the switch.
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith("ZERNIO_") or k == "UNDA_BETA_MEMBER_IDS"})
        return checked

    ms.settings = settings
    previous = ms.settings()
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    public_check()
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    if active == target:
        u28.check_stage(save, head, target, True)
        if mode == "rollback":
            flows_idle()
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
        flows_idle()
        u28.backup(save)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and u28.migrated(), "runtime drift")
        public_check()
        flows_idle()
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
