"""Verify portfolio and account access for Meta business integrations.

bash u76 manifest    check the committed change list offline
bash u76 c | check   status or read-only production checks
bash u76 t | p       isolated tests or tests and production build
bash u76 s | v | d   back up and switch / verify / diagnose
bash u76 rollback    return services to u75 without touching customer data

App-only overlay. Require u75 already deployed with 0069, the original public
site and payment policy. No schema change, ad creation or billing writes.
"""
import fcntl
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
spec = importlib.util.spec_from_file_location("ad_portfolio_release", HERE.with_name("u75.py"))
u75 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u75)
u74 = u75.u74
u73 = u74.u73
u72 = u73.u72
u71 = u72.u71
u70, u69 = u71.u70, u71.u69
u68, u67 = u69.u68, u69.u67
u64, u62 = u68.u64, u68.u62
u36, u35, u34, u33 = u67.u36, u67.u35, u67.u34, u67.u33
u29, u28, uv, vr, weekly, ms = u67.u29, u67.u28, u67.uv, u67.vr, u67.weekly, u67.ms
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "1ebbcf27768c47e7d7b34f990ea4cf860a310d79"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u76", "u76.py", "u76-files"}
AUTH_FILES = u67.AUTH_FILES
# The previous build receipt must be verified against its own inventory.
# New test files only belong to the u76 stage.
UNIT_TESTS, DB_TESTS = set(u75.UNIT_TESTS), set(u75.DB_TESTS)
SQL_FILES, PUBLIC_JS, PUBLIC_SCRIPT = u68.SQL_FILES, u68.PUBLIC_JS, u68.PUBLIC_SCRIPT
diagnostics = u67.diagnostics
CHANGESET = {
    "src/app/workspace/connections-client.tsx",
    "src/infrastructure/meta/ad-accounts.ts",
    "tests/ad-connection-ui.test.mts",
    "tests/ad-flow.test.mts",
    "tests/meta-ad-accounts.test.mts",
}
SQL_FILE = u71.SQL_FILE
test_copy = u71.test_copy


def out(*args):
    p.out("U76", *args)


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u76-files").decode().splitlines()
    need(names == sorted(CHANGESET), "unexpected app or test changes")
    files = set(names)
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", *(f"u{i}-files" for i in range(32, 76))):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                u75.DB_TESTS.add(name)
            elif name not in u75.DB_TESTS:
                u75.UNIT_TESTS.add(name)
    u75.DB_TESTS.add("tests/facebook-store.integration.test.mts")
    need((len(u75.UNIT_TESTS), len(u75.DB_TESTS)) == (141, 46), "u75 inventory drift")
    UNIT_TESTS.update(u75.UNIT_TESTS)
    DB_TESTS.update(u75.DB_TESTS)
    for name in files:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in DB_TESTS:
                DB_TESTS.add(name)
            else:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {
        "tests/channel-study-fixture.ts", "scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
        "tests/publication-bundle-fixture.ts", "tests/weekly-preparation-fixture.ts",
        "tests/social-delivery-fixture.ts", "tests/social-connections-fixture.ts",
        "src/lib/auth/email-layout.ts", "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts",
        "scripts/public/analytics.mjs",
    }
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u68.TOOLS | u69.TOOLS | u70.TOOLS | u71.TOOLS | u72.TOOLS | u73.TOOLS | u74.TOOLS | u75.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    for number in range(33, 68):
        prior = u67 if number == 67 else getattr(u67, "u" + str(number))
        y.TOOLS.update(prior.TOOLS)
    helpers = y.TOOLS | p.HELPERS | p.DEPLOY
    if parent != BASE:
        helpers = {name for name in helpers if name.endswith(".py")} | TOOLS
    for name in sorted(y.FILES | helpers):
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    entries = r.git("ls-tree", "-r", "-z", head).split(b"\0")
    regular = {entry.split(b"\t", 1)[1] for entry in entries if entry.startswith(b"100644 blob ")}
    need(u34.AUTH_SQL.encode() in regular, "missing auth test migration")
    for name in sorted(y.FILES):
        need(name not in r.HOST_OWNED and name.encode() in regular, "source mode " + name)
    u62.sql_source(head)
    u64.migration_sql(head)
    u68.migration_sql(head)
    u71.migration_sql(head)
    need({"tests/facebook-flow.test.mts", "tests/facebook-provider.test.mts", "tests/instagram.test.mts",
          "tests/facebook-view.test.mts"} <= UNIT_TESTS
         and {"tests/facebook-store.integration.test.mts", "tests/channel-store.integration.test.mts",
              "tests/channel-flow.integration.test.mts"} <= DB_TESTS, "missing Meta connection regressions")
    need({"tests/ad-flow.test.mts", "tests/ad-connection-ui.test.mts", "tests/meta-ad-accounts.test.mts"} <= UNIT_TESTS
         and "tests/ad-attempts.integration.test.mts" in DB_TESTS, "missing ad account tests")
    need({"tests/credit-controls.test.mts", "tests/bog-plans-ui.test.mts", "tests/payments.test.mts",
          "tests/public-billing-live.test.mjs"} <= UNIT_TESTS
         and {"tests/personal-offers.integration.test.mts", "tests/bog-plans.integration.test.mts",
              "tests/payments.integration.test.mts", "tests/live-credits.integration.test.mts"} <= DB_TESTS,
         "missing billing regression coverage")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def check_stage(save, head, target, active):
    u62.check_stage(save, head, target, active)
    for name in (*AUTH_FILES, *SQL_FILES, *u64.MIGRATIONS, PUBLIC_SCRIPT, PUBLIC_JS, "scripts/public/policies.mjs"):
        need((target / name).read_bytes() == (OLD / name).read_bytes() == r.blob(head, name), "stage drift " + name)
    need(u64.migrated() and u68.migrated(), "context or payment schema drift")
    need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "ad migration drift")
    need(u71.migrated(), "missing ad connection schema")


def baseline():
    return r.BACKUPS / ("unda-u75-" + OLD.name)


def check_switched(save, head, target, active):
    # uv.switch restores the prior services if any post-switch check fails.
    check_stage(save, head, target, active)
    u68.verify_site(u69.baseline(), True)


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u76-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log")),
        (baseline(), ("u75-ready.json",)),
        (u75.baseline(), ("u74-ready.json",)),
        (u74.baseline(), ("u73-ready.json",)),
        (u73.baseline(), ("u72-ready.json",)),
        (u72.baseline(), ("u71-ready.json",)),
        (u71.baseline(), ("u70-ready.json",)),
        (u70.baseline(), ("u69-ready.json",)),
        (u69.baseline(), ("u68-ready.json", "public.json")),
        (target, (*sorted(CHANGESET), SQL_FILE, u35.SQL_FILE, u62.SQL_FILE, *u64.MIGRATIONS, *SQL_FILES, PUBLIC_SCRIPT, PUBLIC_JS, ".next/BUILD_ID",
                  ".next/server/app/cabinet/page.js", ".next/server/app/beta/login/route.js",
                  ".next/server/app/(auth)/login/page.js", *sorted(AUTH_FILES),
                  ".next/server/app/api/meta/trial/route.js", ".next/server/app/api/meta/callback/route.js",
                  ".next/server/app/sandbox/pay/route.js", ".next/server/app/sandbox/start/route.js",
                  ".next/server/app/sandbox/manage/route.js", ".next/server/app/sandbox/credits/route.js",
                  ".next/server/app/offer/[code]/action/route.js", ".next/server/app/payment/bog/[id]/route.js",
                  ".next/server/app/api/billing/bog/callback/route.js")),
    ):
        for name in names:
            path = base / name
            need(path.resolve() == path and path.is_file() and path.stat().st_uid == 0 and not path.stat().st_mode & 0o022,
                 "unsafe build receipt " + name)
            record[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    if create:
        with proof.open("x") as stream:
            json.dump(record, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
    need(proof.resolve() == proof and proof.is_file() and proof.stat().st_uid == 0 and
         not proof.stat().st_mode & 0o077 and json.loads(proof.read_text()) == record,
         "prepared test or build receipt changed")
    need(record[PUBLIC_JS] == json.loads((u69.baseline() / "public.json").read_text())["after"]["unda-analytics.js"],
         "public analytics differs from app")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u76-" + target.name)
    tests = r.BACKUPS / ("unda-u76-tests-" + target.name)
    ms.diagnostics = diagnostics
    if mode == "d":
        for directory, logs in ((tests, ("integration.log", "unit.log")), (save, ("test.log", "build.log"))):
            if directory.exists():
                weekly.protected(directory)
                for log in logs:
                    diagnostics(directory / log)
        return
    active = r.working(r.WEB)
    out(active.name, "->", target.name)
    need(active in (OLD, target) and target != OLD, "active release changed")
    prior = baseline()
    weekly.protected(prior)
    need((prior / "commit").read_text() == BASE, "u75 baseline checkpoint")
    weekly.protected(u75.baseline())
    need((u75.baseline() / "commit").read_text() == u75.BASE, "u74 checkpoint")
    weekly.protected(u74.baseline())
    need((u74.baseline() / "commit").read_text() == u74.BASE, "u73 checkpoint")
    weekly.protected(u73.baseline())
    need((u73.baseline() / "commit").read_text() == u73.BASE, "u72 checkpoint")
    weekly.protected(u72.baseline())
    need((u72.baseline() / "commit").read_text() == u72.BASE, "u71 checkpoint")
    weekly.protected(u71.baseline())
    need((u71.baseline() / "commit").read_text() == u71.BASE, "u70 checkpoint")
    weekly.protected(u70.baseline())
    need((u70.baseline() / "commit").read_text() == u70.BASE, "u69 checkpoint")
    weekly.protected(u69.baseline())
    need((u69.baseline() / "commit").read_text() == u69.BASE, "u68 public checkpoint")
    u75.seal(prior, OLD, BASE)
    need(u62.migrated() and u64.migrated(), "missing baseline team schema")
    need(u68.migrated(), "missing u68 payment schema")
    need(u71.migrated(), "missing u71 ad schema")
    env = r.environment()
    config = u68.live_config(env)
    if mode == "c":
        out("CONFIG", json.dumps({"U76_LIVE": active == target, "LIVE_BOG_POLICY": config,
                                  "BOG_READY": r.credentials(True), "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "PAYMENT_SCHEMA": True, "AD_SCHEMA": True,
                                  "PUBLISHING": env.get("SOCIAL_PUBLISHING_ENABLED", "false") == "true",
                                  "DISK_MB": min(shutil.disk_usage(r.ROOT).free,shutil.disk_usage(r.BACKUPS).free)//(1024**2)},
                                 sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = u67.out = out
    uv.check_app = check_switched
    ms.x.probes = y.x.probes = u34.anonymous_probes
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith(("NODE_ENV", "BETTER_AUTH_URL", "UNDA_PAYMENT_", "UNDA_TEAM_CACHE", "BOG_",
                                         "ZERNIO_", "UNDA_BETA_", "UNDA_REVIEW_", "AUTH_EMAIL_", "SMTP_", "RESEND_"))})
        checked["_discount_checkpoint"] = u36.pricing_checkpoint()
        return checked

    ms.settings = settings
    previous = ms.settings()
    if mode != "rollback":
        need(config and r.credentials(True), "unexpected live checkout configuration")
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated() and u35.migrated(), "missing plan schema")
    out("BASELINE_SCHEMA_OK", "PAYMENT_SCHEMA_OK", "AD_SCHEMA_OK")
    u68.verify_site(u69.baseline(), True)
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    for name in (SQL_FILE, u35.SQL_FILE, u62.SQL_FILE, *u64.MIGRATIONS, *SQL_FILES, PUBLIC_JS, PUBLIC_SCRIPT, *AUTH_FILES):
        need((OLD / name).read_bytes() == r.blob(BASE, name) == r.blob(head, name), "baseline drift " + name)
    if active == target:
        check_stage(save, head, target, True)
        seal(save, target, head)
        if mode == "rollback":
            r.sql("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM weekly_planning_events
               WHERE kind='studio-order' AND payload->>'state'='working') THEN
               RAISE EXCEPTION 'Private production still active'; END IF; END $$;""")
            p.g.ready()
            u33.flows_idle()
            need(ms.settings() == previous, "runtime drift before rollback")
            u68.checkout_idle()
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_PUBLIC_OK", "SCHEMA_RETAINED")
            return
        uv.media_tools()
        u34.anonymous_probes(True)
        out("VERIFIED", target.name, "BOG_LIVE_POLICY_OK", "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
    if mode in ("check", "s"):
        u34.anonymous_probes(True)
    out("PREFLIGHT_OK", "LIVE_BOG_POLICY_READY")
    if mode == "check":
        return
    if mode == "t" or not os.path.lexists(save):
        need(min(shutil.disk_usage(r.ROOT).free, shutil.disk_usage(r.BACKUPS).free) > 3 * 1024 ** 3,
             "less than 3 GB free")
    tests.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(tests)
    if mode == "t":
        test_copy(head, tests, True)
        return
    fresh = not os.path.lexists(save)
    if fresh:
        need(not os.path.lexists(target), "missing checkpoint")
        test_copy(head, tests, False)
        r.TESTS = sorted(UNIT_TESTS)
        try:
            r.app = u67.stage_task
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
        weekly.protected(save)
        shutil.copyfile(tests / "integration.log", save / "isolated.log")
    check_stage(save, head, target, False)
    seal(save, target, head, fresh)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u33.flows_idle()
        u71.backup(save, True)
        out("BACKUP_OK")
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated()
             and u62.migrated() and u64.migrated(), "runtime drift")
        u75.seal(prior, OLD, BASE)
        seal(save, target, head)
        u68.verify_site(u69.baseline(), True)
        u33.flows_idle()
        p.g.ready()
        need(ms.settings() == previous and u68.migrated() and u71.migrated(), "drift before switch")
        out("SCHEMA_OK", "0066-0069", "UNCHANGED")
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
