"""Unified payments and matching public site on the private UNDA deployment.

bash u68 manifest    offline verification of the committed changes
bash u68 c | check   status or read-only host checks
bash u68 t | p       disposable tests or tests and a private production build
bash u68 s | v | d   back up, migrate, switch and verify / verify / diagnose
bash u68 rollback    restore the app, workers and public directory, retaining all orders

No changes to Nginx, credentials, discounts, membership, automatic publishing or timers.
Tests run with synthetic orders and without access to provider APIs.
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
spec = importlib.util.spec_from_file_location("ad_release", HERE.with_name("u67.py"))
u67 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u67)
u64, u62, u41, u40 = u67.u64, u67.u62, u67.u41, u67.u40
u36, u35, u34, u33 = u67.u36, u67.u35, u67.u34, u67.u33
u29, u28, uv, vr, weekly, ms = u67.u29, u67.u28, u67.uv, u67.vr, u67.weekly, u67.ms
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "5572ca1837dc854498a8ecb211d93ec78c116204"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u68", "u68.py", "u68-files"}
AUTH_FILES = u67.AUTH_FILES
UNIT_TESTS, DB_TESTS = set(u67.UNIT_TESTS), set(u67.DB_TESTS)
UNIT_TESTS.update({"tests/unda-analytics.test.mjs", "tests/public-analytics.test.mjs",
                   "tests/registration-plans.test.mts", "tests/offer-ui.test.mts", "tests/public-short-study.test.mjs"})
DB_TESTS.update("tests/" + name + ".integration.test.mts" for name in (
    "checkout", "credit-payments", "credit-local", "flitt-merchant", "admin-offers", "pilot-subscription", "pilot-annual"
))
PUBLIC_SCRIPT = "scripts/public/billing-live.mjs"
PUBLIC_JS = "public/unda-analytics.js"
PUBLIC_ASSETS = {"assets/main.js", "unda-analytics.js"}
ms.PUBLIC_ASSETS |= PUBLIC_ASSETS
ms.PUBLIC_CHANGED = set(p.s.PAGES) | PUBLIC_ASSETS
diagnostics = u67.diagnostics


def out(*args):
    p.out("U68", *args)


# Limit the inherited ledger check to its own suffix. A later or partial
# payment migration is rejected even if all earlier migrations still match.
u64.LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) BETWEEN '0063' AND '0065' ORDER BY name"""
LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4)>='0066' ORDER BY name"""
MIGRATIONS = ("0066_payment_providers.sql", "0067_live_credits.sql", "0068_payment_history.sql")
SQL_FILES = tuple("db/migrations/" + name for name in MIGRATIONS)
PROVIDER = """SELECT FROM pg_attribute WHERE attrelid='public.offer_payments'::regclass
    AND attname='provider' AND NOT attisdropped"""
OLD_SHAPE = f"""NOT EXISTS ({PROVIDER}) AND to_regclass('public.live_credit_orders') IS NULL
    AND to_regclass('public.payment_history') IS NULL"""
NEW = f"""EXISTS ({PROVIDER} AND attnotnull AND atthasdef)
    AND EXISTS (SELECT FROM pg_class WHERE oid=to_regclass('public.live_credit_orders')
       AND relkind='r' AND relpersistence='p' AND NOT EXISTS (SELECT FROM aclexplode(relacl) WHERE grantee=0))
    AND EXISTS (SELECT FROM pg_constraint WHERE conrelid=to_regclass('public.live_credit_orders')
       AND convalidated AND contype='p')
    AND EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.live_credit_inflight')
       AND indrelid=to_regclass('public.live_credit_orders') AND indisvalid AND indisunique AND indpred IS NOT NULL)
    AND EXISTS (SELECT FROM pg_class WHERE oid=to_regclass('public.payment_history') AND relkind='v'
       AND NOT EXISTS (SELECT FROM aclexplode(relacl) WHERE grantee=0))"""


def migrated():
    versions = r.sql(LEDGER + ";").splitlines()
    need(versions in ([], list(MIGRATIONS)), "unexpected migration after 0065")
    need(r.sql("SELECT " + (NEW if versions else OLD_SHAPE) + ";") == "t", "payment schema drift")
    return bool(versions)


def migration_sql(head):
    # Schema-only pg_dump produces the same structure with an empty ledger.
    # Apply the three changes as a single transaction in both cases.
    commands = [
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE public.schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR ({OLD_SHAPE}) IS NOT TRUE OR ({u35.NEW}) IS NOT TRUE "
        f"OR ({u64.NEW}) IS NOT TRUE THEN RAISE EXCEPTION 'unexpected payment baseline'; END IF; END $$;",
    ]
    for name, path in zip(MIGRATIONS, SQL_FILES):
        source = r.blob(head, path).decode()
        need(source.strip() and not re.search(r"(?im)^\s*(?:\\|BEGIN\s*;|COMMIT\s*;|ROLLBACK\s*;)", source),
             "unexpected control statement in " + name)
        commands.extend((source, f"INSERT INTO public.schema_migrations(name) VALUES ('{name}');"))
    commands.extend([
        f"DO $$ BEGIN IF ({NEW}) IS NOT TRUE OR (SELECT count(*) FROM ({LEDGER}) q)<>3 "
        "OR EXISTS (SELECT FROM public.offer_payments WHERE provider IS DISTINCT FROM 'bog') "
        "OR EXISTS (SELECT FROM public.live_credit_orders) THEN RAISE EXCEPTION 'unexpected payment schema'; END IF; END $$;",
        "SELECT id,provider,state FROM public.live_credit_orders LIMIT 0; SELECT id,provider,kind,state FROM public.payment_history LIMIT 0;",
        "COMMIT;",
    ])
    return "\n".join(commands)


def manifest(head, parent=BASE):
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u68-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        (p.s.ALLOWED.fullmatch(name) or name == PUBLIC_JS) and Path(name).as_posix() == name
        and ".." not in Path(name).parts and ".env" not in name and name not in r.HOST_OWNED | AUTH_FILES and (
            name.startswith("src/") and name.endswith((".ts", ".tsx", ".mjs", ".mts", ".css")) or
            name.startswith("tests/") and name.endswith((".mts", ".ts", ".mjs", ".tsx")) or
            name.startswith("scripts/public/") and name.endswith(".mjs") or
            name in SQL_FILES or name in (PUBLIC_JS, "scripts/flitt/maintenance.mts")
        ) for name in files), "invalid or unsorted u68-files")
    required = {*SQL_FILES, PUBLIC_SCRIPT, PUBLIC_JS, "scripts/public/policies.mjs", "tests/public-billing-live.test.mjs",
                "tests/payments.test.mts", "tests/payments.integration.test.mts", "tests/live-credits.integration.test.mts"}
    need(required <= files, "missing payment changes " + str(sorted(required - files)))
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    documentation = {name for name in delta if name.startswith("docs/") and name.endswith(".md")}
    need(delta == files | TOOLS | documentation, "unexpected diff " + str(sorted(delta ^ (files | TOOLS | documentation))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", *(f"u{i}-files" for i in range(32, 68))):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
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
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | TOOLS | {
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
    migration_sql(head)
    need({"tests/credit-controls.test.mts", "tests/bog-plans-ui.test.mts", "tests/payments.test.mts",
          "tests/public-billing-live.test.mjs"} <= UNIT_TESTS
         and {"tests/personal-offers.integration.test.mts", "tests/bog-plans.integration.test.mts",
              "tests/payments.integration.test.mts", "tests/live-credits.integration.test.mts"} <= DB_TESTS,
         "missing billing regression coverage")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def public_script(save, target, script, stage, *args):
    """Adapt the staged-site copier to our two passes, both network isolated."""
    checking = script == "manager-check.mjs"
    need(checking or script == "manager.mjs", "unexpected public tool")
    log = save / ("billing-check.log" if checking else "billing-stage.log")
    command = ["systemd-run", "--no-ask-password", "--quiet", "--wait", "--pipe", "--collect",
               "--uid=unda", "--gid=unda", "--working-directory=" + str(target),
               "-p", "RuntimeMaxSec=80s", "-p", "PrivateNetwork=yes", "-p", "PrivateTmp=yes",
               "-p", "NoNewPrivileges=yes", "-p", "InaccessiblePaths=/run/postgresql",
               "-p", "ProtectSystem=strict"]
    if not checking:
        command.extend(["-p", "ReadWritePaths=" + str(stage)])
    command.extend(["/usr/bin/env", "-i", "HOME=/tmp", "PATH=" + os.environ["PATH"], "LANG=C.UTF-8",
                    "PREVIOUS_POLICIES=" + str(OLD / "scripts/public/policies.mjs"),
                    "node", PUBLIC_SCRIPT, stage])
    if checking:
        command.append("--check")
    try:
        with log.open("wb") as errors:
            response = r.run(*command, data=b"", err=errors, timeout=90)
    except RuntimeError:
        # No environment, DOM or account data is included in diagnostics.
        message = next((line for line in log.read_text(errors="replace").splitlines()
                        if re.fullmatch(r"[a-zA-Z]*Error: [a-zA-Z0-9._ /()-]{1,120}", line)), log.name)
        raise RuntimeError("public billing update: " + message) from None
    need((b"PUBLIC_BILLING_OK" if checking else b"PUBLIC_BILLING_STAGED") in response, "missing site receipt")


def test_copy(head, folder, full):
    # Rehearse the schema upgrade on an empty private cluster, then run
    # transaction tests and site fixtures with no production credentials.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app
    try:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = SQL_FILES[0], migrated, migration_sql, uv.isolated
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = original


def backup(save, applied):
    before = set(save.glob("database.*/unda.dump"))
    u62.backup(save, True)
    created = set(save.glob("database.*/unda.dump")) - before
    need(len(created) == 1, "no new billing backup")
    listing = r.run("pg_restore", "-l", created.pop())
    tables = {"sandbox_credit_orders", "sandbox_credit_settings", "offer_payments", "visual_credit_ledger"}
    if applied:
        tables.add("live_credit_orders")
    for table in tables:
        need(("TABLE DATA public " + table + " ").encode() in listing, "incomplete backup " + table)


def check_stage(save, head, target, active):
    u67.check_stage(save, head, target, active)
    for name in SQL_FILES:
        need((target / name).read_bytes() == r.blob(head, name), "payment migration drift")
    if active:
        need(migrated(), "payment migrations missing")


def verify_site(save, active):
    record = ms.verify_public(save, active)
    before, after = record["before"], record["after"]
    need(before.keys() == after.keys() and {n for n in before if before[n] != after[n]} == ms.PUBLIC_CHANGED,
         "unexpected public changes")
    preview = Path(record["live" if active else "stage"])
    need("https://app.unda.pro/login?next=%2Fcabinet%3Ftab%3Dsubscription%26plan%3D" in (preview / "assets/main.js").read_text(),
         "missing shared checkout link")
    need("Flitt" not in (preview / "social/index.html").read_text(), "old test payment notice")
    return record


def checkout_idle():
    uv.idle()
    # Prior versions do not recognize unsettled credit receipts.
    need(r.sql("SELECT count(*) FROM public.live_credit_orders WHERE state IN ('pending','review');") == "0",
         "live credit settlement pending")


def switch(save, head, target, forward, previous):
    # The inherited switch protects the worker and web restart and atomically
    # exchanges the two static directories. On failure both sides are restored.
    rf.idle = uv.idle if forward else checkout_idle
    ms.check_stage = check_stage
    if not forward:
        checkout_idle()
    ms.coordinated_switch(save, head, target, forward, previous)


def live_config(env):
    return (env.get("NODE_ENV") == "production" and env.get("BETTER_AUTH_URL") in (r.ORIGIN, r.ORIGIN + "/")
            and env.get("UNDA_PAYMENT_MODE", "live") == "live" and env.get("UNDA_PAYMENT_PROVIDER", "bog") == "bog")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u68-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log", "public.json", "billing-stage.log", "billing-check.log")),
        (target, (u35.SQL_FILE, u62.SQL_FILE, *u64.MIGRATIONS, *SQL_FILES, PUBLIC_SCRIPT, PUBLIC_JS, ".next/BUILD_ID",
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
    need(record[PUBLIC_JS] == json.loads((save / "public.json").read_text())["after"]["unda-analytics.js"],
         "public analytics differs from app")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u68-" + target.name)
    tests = r.BACKUPS / ("unda-u68-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-u67-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    prior_proof = baseline / "u67-ready.json"
    need(prior_proof.resolve() == prior_proof and prior_proof.is_file()
         and prior_proof.stat().st_uid == 0 and not prior_proof.stat().st_mode & 0o077, "u67 receipt")
    prior = json.loads(prior_proof.read_text())
    need(prior["head"] == BASE and prior["app"] == u67.BASE and prior["public"] == u33.PUBLIC
         and set(prior["unit"]) <= UNIT_TESTS and set(prior["database"]) <= DB_TESTS
         and prior[".next/BUILD_ID"] == hashlib.sha256((OLD / ".next/BUILD_ID").read_bytes()).hexdigest(),
         "u67 build drift or dropped tests")
    need(u62.migrated() and u64.migrated(), "missing baseline team schema")
    applied = migrated()
    env = r.environment()
    config = live_config(env)
    if mode == "c":
        out("CONFIG", json.dumps({"U68_LIVE": active == target, "LIVE_BOG_POLICY": config,
                                  "BOG_READY": r.credentials(True), "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "PAYMENT_SCHEMA": applied, "PUBLISHING": env.get("SOCIAL_PUBLISHING_ENABLED", "false") == "true",
                                  "DISK_MB": min(shutil.disk_usage(r.ROOT).free,shutil.disk_usage(r.BACKUPS).free)//(1024**2)},
                                 sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = u67.out = out
    ms.public_script = public_script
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
    out("BASELINE_SCHEMA_OK", "PAYMENT_SCHEMA_OK" if applied else "PENDING_0066_0068")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    need(not any(os.path.lexists(OLD / path) for path in SQL_FILES), "payment migration in old app")
    for name in (u35.SQL_FILE, u62.SQL_FILE, *u64.MIGRATIONS, PUBLIC_JS):
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)
    for name in AUTH_FILES:
        need((OLD / name).read_bytes() == r.blob(BASE, name) == r.blob(head, name), "auth baseline drift")
        need(prior[name] == hashlib.sha256((OLD / name).read_bytes()).hexdigest(), "auth receipt drift")
    if active == target:
        check_stage(save, head, target, True)
        seal(save, target, head)
        verify_site(save, True)
        if mode == "rollback":
            r.sql("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM weekly_planning_events
               WHERE kind='studio-order' AND payload->>'state'='working') THEN
               RAISE EXCEPTION 'Private production still active'; END IF; END $$;""")
            p.g.ready()
            u33.flows_idle()
            need(ms.settings() == previous, "runtime drift before rollback")
            switch(save, head, target, False, previous)
            u40.site_check(u41.BASE)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_PUBLIC_OK", "SCHEMA_RETAINED")
            return
        uv.media_tools()
        u34.anonymous_probes(True)
        out("VERIFIED", target.name, "BOG_LIVE_POLICY_OK", "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    u40.site_check(u41.BASE)
    uv.media_tools()
    if mode in ("check", "s"):
        u34.anonymous_probes(True)
    out("PREFLIGHT_OK", "LIVE_BOG_POLICY_READY")
    if mode == "check":
        return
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
    if fresh:
        ms.prepare_public(save, target)
    seal(save, target, head, fresh)
    verify_site(save, False)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u33.flows_idle()
        backup(save, applied)
        out("BACKUP_OK")
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated()
             and u62.migrated() and u64.migrated(), "runtime drift")
        u40.site_check(u41.BASE)
        seal(save, target, head)
        verify_site(save, False)
        u33.flows_idle()
        p.g.ready()
        need(ms.settings() == previous and migrated() == applied, "drift before migration")
        if not applied:
            r.sql(migration_sql(head), timeout=300)
        need(migrated() and u64.migrated(), "payment schema verification failed")
        out("SCHEMA_OK", "0066-0068")
        switch(save, head, target, True, previous)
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
