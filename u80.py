"""Publish UNDA's public policy pages and the same cabinet text on u79.

bash u80 manifest    verify parent, source scope and previous inventory
bash u80 c | check   status or read-only preflight
bash u80 t | p       disposable tests or prepare the site and application
bash u80 s | v | d   back up and switch / verify / limited diagnostics
bash u80 rollback    restore both the u79 app and the pre-release public site

No migrations or changes to credentials, permissions, billing or access rules.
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
spec = importlib.util.spec_from_file_location("editor_release", HERE.with_name("u79.py"))
u79 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u79)
u77, u71, u69, u68, u67, vr = u79.u77, u79.u71, u79.u69, u79.u68, u79.u67, u79.vr
u64, u62, u36, u35, u34, u33 = u79.u64, u79.u62, u79.u36, u79.u35, u79.u34, u79.u33
u29, u28, uv, weekly, ms = u79.u29, u79.u28, u79.uv, u79.weekly, u79.ms
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "3da8a126631c4d992245cc8ee7c9ba932009372f"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u80", "u80.py", "u80-files"}
SCRIPT = "scripts/public/meta-policies.mjs"
TEST = "tests/meta-policies.test.mjs"
SOURCE_SHA256 = "21e829c3d87386433e4485c9f2112a004920b17d6184430aa5b7f2075c101bfc"
CHANGESET = {SCRIPT, TEST, "scripts/public/policies.mjs", "src/app/(policies)/policy.tsx",
             "scripts/public/launch.mjs", "tests/google-privacy.test.mjs"}
UNCHANGED = {*u79.AUTH_FILES, *u79.SQL_FILES, *u64.MIGRATIONS, u35.SQL_FILE, u62.SQL_FILE,
             u71.SQL_FILE, u77.SQL_FILE, u68.PUBLIC_JS, u68.PUBLIC_SCRIPT, "src/application/subscriptions/catalog.mjs"}
PAGES = ("privacy", "terms", "refunds")
PUBLIC = u69.baseline()
PRIOR = r.BACKUPS / ("unda-u79-" + OLD.name)
ms.PUBLIC_CHANGED = {name + "/index.html" for name in PAGES}
still_current, diagnostics = u79.still_current, u79.diagnostics


def out(*args):
    p.out("U80", *args)


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    parent = r.git("rev-parse", "--verify", parent + "^{commit}").decode().strip()
    need(r.git("rev-list", "--parents", "-n", "1", head).decode().split() == [head, parent], "unexpected release parent")
    names = r.blob(head, "u80-files").decode().splitlines()
    need(names == sorted(CHANGESET), "unexpected policy files")
    reviewed = hashlib.sha256()
    for name in names:
        reviewed.update(name.encode() + b"\0" + hashlib.sha256(r.blob(head, name)).digest())
    need(reviewed.hexdigest() == SOURCE_SHA256, "unreviewed source contents")
    files = set(names)
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    docs = {name for name in delta if re.fullmatch(r"docs/[\w.-]+\.md", name)}
    need(delta == files | TOOLS | docs, "unexpected diff " + str(sorted(delta ^ (files | TOOLS | docs))))
    # Recreate u79's test inventory for its original build receipt. Construct
    # new sets for u80 so the parent seal remains verifiable after preparation.
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", *(f"u{i}-files" for i in range(32, 80))):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                u79.DB_TESTS.add(name)
            elif name not in u79.DB_TESTS:
                u79.UNIT_TESTS.add(name)
    u79.DB_TESTS.add("tests/facebook-store.integration.test.mts")
    need(TEST not in u79.UNIT_TESTS and "tests/google-privacy.test.mjs" in u79.UNIT_TESTS,
         "unexpected policy test baseline")
    UNIT_TESTS = u79.UNIT_TESTS | {TEST}
    DB_TESTS = set(u79.DB_TESTS)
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
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    for number in range(33, 80):
        prior = u79 if number == 79 else getattr(u79 if number >= 67 else u67, "u" + str(number))
        y.TOOLS.update(prior.TOOLS)
    helpers = y.TOOLS | p.HELPERS | p.DEPLOY
    if parent != BASE:
        helpers = {name for name in helpers if name.endswith(".py")} | TOOLS
    for name in sorted(y.FILES | helpers | docs):
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    entries = r.git("ls-tree", "-r", "-z", head).split(b"\0")
    regular = {entry.split(b"\t", 1)[1] for entry in entries if entry.startswith(b"100644 blob ")}
    need(u34.AUTH_SQL.encode() in regular, "missing auth test migration")
    for name in sorted(y.FILES | TOOLS | docs):
        need(name not in r.HOST_OWNED and name.encode() in regular, "source mode " + name)
    u62.sql_source(head)
    u64.migration_sql(head)
    u68.migration_sql(head)
    u71.migration_sql(head)
    u77.migration_sql(head)
    need({"tests/facebook-flow.test.mts", "tests/facebook-provider.test.mts", "tests/instagram.test.mts",
          "tests/facebook-view.test.mts"} <= UNIT_TESTS
         and {"tests/facebook-store.integration.test.mts", "tests/channel-store.integration.test.mts",
              "tests/channel-flow.integration.test.mts"} <= DB_TESTS, "missing Meta connection regressions")
    need({"tests/ad-flow.test.mts", "tests/ad-connection-ui.test.mts", "tests/meta-ad-accounts.test.mts"} <= UNIT_TESTS
         and "tests/ad-attempts.integration.test.mts" in DB_TESTS, "missing ad account tests")
    need({"tests/meta-audience-research.test.mts", "tests/growth-audience.test.mts",
          "tests/technical-comparison.test.mts"} <= UNIT_TESTS
         and "tests/growth-audience.integration.test.mts" in DB_TESTS, "missing audience research tests")
    need({"tests/credit-controls.test.mts", "tests/bog-plans-ui.test.mts", "tests/payments.test.mts",
          "tests/public-billing-live.test.mjs"} <= UNIT_TESTS
         and {"tests/personal-offers.integration.test.mts", "tests/bog-plans.integration.test.mts",
              "tests/payments.integration.test.mts", "tests/live-credits.integration.test.mts"} <= DB_TESTS,
         "missing billing regression coverage")
    need("tests/editor-dialogue.test.mts" in UNIT_TESTS and
         "tests/editor-question-context.test.mts" in UNIT_TESTS, "missing editor regressions")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def public_script(save, target, script, stage, *args):
    """Adapt the staged-site copier to our two passes, both network isolated."""
    checking = script == "manager-check.mjs"
    need(checking or script == "manager.mjs", "unexpected public tool")
    log = save / ("policies-check.log" if checking else "policies-stage.log")
    command = ["systemd-run", "--no-ask-password", "--quiet", "--wait", "--pipe", "--collect",
               "--uid=unda", "--gid=unda", "--working-directory=" + str(target),
               "-p", "RuntimeMaxSec=80s", "-p", "PrivateNetwork=yes", "-p", "PrivateTmp=yes",
               "-p", "NoNewPrivileges=yes", "-p", "InaccessiblePaths=/run/postgresql",
               "-p", "ProtectSystem=strict"]
    if not checking:
        command.extend(["-p", "ReadWritePaths=" + str(stage)])
    command.extend(["/usr/bin/env", "-i", "HOME=/tmp", "PATH=" + os.environ["PATH"], "LANG=C.UTF-8",
                    "PREVIOUS_POLICIES=" + str(OLD / "scripts/public/policies.mjs"),
                    "node", SCRIPT, stage])
    if checking:
        command.append("--check")
    try:
        with log.open("wb") as errors:
            response = r.run(*command, data=b"", err=errors, timeout=90)
    except RuntimeError:
        # No environment, DOM or account data is included in diagnostics.
        message = next((line for line in log.read_text(errors="replace").splitlines()
                        if re.fullmatch(r"[a-zA-Z]*Error: [a-zA-Z0-9._ /()-]{1,120}", line)), log.name)
        raise RuntimeError("public policy update: " + message) from None
    need((b"PUBLIC_META_OK" if checking else b"PUBLIC_META_STAGED") in response, "missing site receipt")


def test_copy(head, folder, full):
    # Use u77's existing schema and only rehearse migrations on disposable data.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app
    try:
        ms.SQL_FILE, ms.migrated, r.app = u77.SQL_FILE, u77.migrated, uv.isolated
        ms.migration_sql = lambda commit: u77.migration_sql(commit, rehearsal=True)
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = original


def baseline(active):
    weekly.protected(PRIOR)
    need((PRIOR / "commit").read_text() == BASE, "u79 checkpoint")
    for number in range(79, 68, -1):
        release = u79 if number == 79 else getattr(u79, "u" + str(number))
        folder = release.baseline()
        weekly.protected(folder)
        need((folder / "commit").read_text() == release.BASE, "invalid baseline " + folder.name)
    u79.seal(PRIOR, OLD, BASE)
    if not active:
        # The previous static release belongs to u68. Only its published
        # directory is expected to change after the coordinated switch.
        ms.verify_public(PUBLIC, True)
    u29.baseline_sources()
    for name in UNCHANGED:
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)


def check_stage(save, head, target, active):
    u62.check_stage(save, head, target, active)
    for name in UNCHANGED:
        need((target / name).read_bytes() == (OLD / name).read_bytes() == r.blob(head, name), "stage drift " + name)
    need(u64.migrated() and u68.migrated() and u77.migrated(), "context, payment or audience schema drift")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u80-ready.json"
    record = dict(head=head, app=BASE, public=u69.BASE, unit=sorted(ms.TESTS), database=sorted(ms.DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log", "public.json", "policies-stage.log", "policies-check.log")),
        (PRIOR, ("u79-ready.json",)),
        (target, (*sorted(CHANGESET | UNCHANGED), ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                  *(f".next/server/app/(policies)/{slug}/page.js" for slug in PAGES),
                  ".next/server/app/api/meta/trial/route.js", ".next/server/app/api/meta/callback/route.js",
                  ".next/server/app/api/billing/bog/callback/route.js")),
    ):
        for name in names:
            path = base / name
            need(path.resolve() == path and path.is_file() and path.stat().st_uid == 0 and not path.stat().st_mode & 0o022,
                 "unsafe build receipt " + name)
            record[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    site = json.loads((save / "public.json").read_text())
    before, after = site["before"], site["after"]
    need(before == json.loads((PUBLIC / "public.json").read_text())["after"] and before.keys() == after.keys()
         and {n for n in before if before[n] != after[n]} == ms.PUBLIC_CHANGED, "unexpected site changes")
    need(record[u68.PUBLIC_JS] == after["unda-analytics.js"], "public analytics differs from app")
    if create:
        with proof.open("x") as stream:
            json.dump(record, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
    need(proof.resolve() == proof and proof.is_file() and proof.stat().st_uid == 0 and
         not proof.stat().st_mode & 0o077 and json.loads(proof.read_text()) == record,
         "prepared test or build receipt changed")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u80-" + target.name)
    tests = r.BACKUPS / ("unda-u80-tests-" + target.name)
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
    need(u62.migrated() and u64.migrated() and u68.migrated() and u77.migrated(), "missing baseline schema")
    if mode == "c":
        out("CONFIG", json.dumps({"U80_LIVE": active == target, "DISK_MB":
            min(shutil.disk_usage(r.ROOT).free, shutil.disk_usage(r.BACKUPS).free) // (1024**2)}))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = u67.out = out
    ms.public_script, ms.check_stage = public_script, check_stage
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
        need(u68.live_config(previous) and r.credentials(True), "unexpected live checkout configuration")
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated() and u35.migrated(), "missing plan schema")
    out("BASELINE_SCHEMA_OK", "PAYMENT_SCHEMA_OK", "AD_SCHEMA_OK")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline(active == target)
    if active == target:
        check_stage(save, head, target, True)
        seal(save, target, head)
        ms.verify_public(save, True)
        if mode == "rollback":
            r.sql("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM weekly_planning_events
               WHERE kind='studio-order' AND payload->>'state'='working') THEN
               RAISE EXCEPTION 'Private production still active'; END IF; END $$;""")
            p.g.ready()
            u33.flows_idle()
            need(ms.settings() == previous, "runtime drift before rollback")
            u68.checkout_idle()
            still_current(head, target)
            rf.idle = u68.checkout_idle
            ms.coordinated_switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_PUBLIC_OK", "SCHEMA_RETAINED")
            return
        uv.media_tools()
        u34.anonymous_probes(True)
        out("VERIFIED", target.name, "POLICIES_OK", "APP_PUBLIC_BETA_WORKERS_OK")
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
        r.TESTS = sorted(ms.TESTS)
        try:
            r.app = u67.stage_task
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
        weekly.protected(save)
        shutil.copyfile(tests / "integration.log", save / "isolated.log")
    check_stage(save, head, target, False)
    if fresh:
        ms.prepare_public(save, target)
    seal(save, target, head, fresh)
    ms.verify_public(save, False)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u33.flows_idle()
        still_current(head, OLD)
        u71.backup(save, True)
        out("BACKUP_OK")
        baseline(False)
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated()
             and u62.migrated() and u64.migrated(), "runtime drift")
        seal(save, target, head)
        ms.verify_public(save, False)
        u33.flows_idle()
        p.g.ready()
        need(ms.settings() == previous and u68.migrated() and u77.migrated(), "drift before switch")
        still_current(head, OLD)
        out("SCHEMA_OK", "0066-0070", "UNCHANGED")
        rf.idle = uv.idle
        ms.coordinated_switch(save, head, target, True, previous)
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
