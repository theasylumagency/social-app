"""UNDA BOG plan release. Does not grant prices, submit orders or change secrets.

bash u35 manifest [local-parent]   check the committed source set offline
bash u35 c | check                 deployment status or read-only preflight
bash u35 t | p                     disposable PostgreSQL tests or private build
bash u35 s | v | d | rollback      deploy, verify, diagnose or return to u34

The server checks out the exact u34 base. Rehearse the additive migration on
schema only. Preserve the ledger, payments and credentials across rollback.
The operator selects the account separately after successful deployment.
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
spec = importlib.util.spec_from_file_location("beta_email_release", HERE.with_name("u34.py"))
u34 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u34)
u33, u29, u28, uv = u34.u33, u34.u29, u34.u28, u34.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "81ca23bbbf6c03f0bc685dc32da466522924b76b"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u35", "u35.py", "u35-files", "e35", "e35.py"}
MIGRATION = "0061_bog_plans.sql"
SQL_FILE = "db/migrations/" + MIGRATION
UNIT_TESTS = u34.UNIT_TESTS | {"tests/bog-gateway.test.mjs"}
DB_TESTS = u34.DB_TESTS | {"tests/manager-slots.integration.test.mts", "tests/personal-offers.integration.test.mts"}
# The previous check covered its own two versions and refused any later
# version. Check those two and validate the remaining suffix separately.
u28.LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) BETWEEN '0059' AND '0060' ORDER BY name"""
LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) >= '0061' ORDER BY name"""
NEW = """to_regclass('public.bog_plan_access') IS NOT NULL AND
    (SELECT count(*) FROM pg_constraint WHERE convalidated AND conrelid=to_regclass('public.bog_plan_access')
       AND ((contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (singleton)')
         OR (contype='f' AND confrelid IN ('public.auth_user'::regclass,'public.workspaces'::regclass))
         OR (contype='c' AND conname IN ('bog_plan_access_singleton_check','bog_plan_access_divisor_check'))))=5 AND
    EXISTS (SELECT FROM pg_index WHERE indisunique AND indisvalid AND indexrelid=to_regclass('public.bog_one_pending')
       AND indrelid='public.personal_offers'::regclass) AND
    EXISTS (SELECT FROM pg_constraint WHERE convalidated AND conrelid='public.personal_offers'::regclass
       AND contype='c' AND conname='bog_plan_terms') AND
    (SELECT count(*) FROM pg_attribute WHERE attrelid='public.personal_offers'::regclass
      AND NOT attisdropped AND ((attname='catalog_amount' AND atttypid='integer'::regtype)
        OR (attname='manager_extra' AND atttypid='smallint'::regtype)
        OR (attname='parent_plan_id' AND atttypid='uuid'::regtype)))=3 AND
    EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.billing_access'::regclass
      AND attname='manager_extra' AND atttypid='smallint'::regtype AND NOT attisdropped)"""
OLD_SHAPE = """to_regclass('public.bog_plan_access') IS NULL AND NOT EXISTS (
    SELECT FROM pg_attribute WHERE NOT attisdropped AND (
      (attrelid='public.personal_offers'::regclass AND attname IN ('catalog_amount','manager_extra','parent_plan_id'))
      OR (attrelid='public.billing_access'::regclass AND attname='manager_extra')))"""
COLUMNS = """SELECT singleton,owner_id,workspace_id,divisor,enabled,updated_at FROM public.bog_plan_access LIMIT 0;
    SELECT catalog_amount,manager_extra,parent_plan_id FROM public.personal_offers LIMIT 0;
    SELECT workspace_id,amount,access_plan,manager_extra FROM public.billing_access LIMIT 0;"""


def out(*args):
    p.out("U35", *args)


def migrated():
    rows = r.sql(LEDGER + ";").splitlines()
    need(rows in ([], [MIGRATION]), "conflicting migration after 0060")
    need(r.sql("SELECT " + (NEW if rows else OLD_SHAPE) + ";") == "t", "plan schema drift")
    if rows:
        r.sql("BEGIN READ ONLY; " + COLUMNS + " COMMIT;")
    return bool(rows)


def sql_source(head):
    source = r.blob(head, SQL_FILE).decode()
    need(source.strip() and not re.search(r"(?im)^\s*(?:\\|BEGIN\s*;|COMMIT\s*;|ROLLBACK\s*;)", source),
         "expected one transaction without psql commands")
    return source


def migration_sql(head):
    # pg_dump --schema-only does not include rows from schema_migrations.
    # The catalog and shape checks hold for rehearsal and deployment alike.
    return "\n".join([
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        "LOCK TABLE personal_offers IN ACCESS EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR NOT ({OLD_SHAPE}) OR NOT ({u28.MIGRATED}) THEN "
        "RAISE EXCEPTION 'unexpected base schema'; END IF; END $$;",
        sql_source(head),
        f"INSERT INTO schema_migrations(name) VALUES ('{MIGRATION}');",
        COLUMNS,
        f"DO $$ BEGIN IF NOT ({NEW}) OR EXISTS (SELECT FROM bog_plan_access) OR "
        "EXISTS (SELECT FROM personal_offers WHERE catalog_amount IS NOT NULL OR "
        "parent_plan_id IS NOT NULL OR coalesce(manager_extra,0)<>0) THEN "
        "RAISE EXCEPTION 'unexpected plan data'; END IF; END $$;",
        "COMMIT;",
    ])


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u35-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and Path(name).as_posix() == name and ".." not in Path(name).parts
        and ".env" not in name and name not in r.HOST_OWNED and (
            name == SQL_FILE or
            name.startswith("src/") and name.endswith((".ts", ".tsx", ".mjs", ".mts", ".css")) or
            name.startswith("tests/") and name.endswith((".mts", ".ts", ".mjs", ".tsx"))
        ) for name in files), "invalid or unsorted u35-files")
    need(SQL_FILE in files and any(name.startswith("src/lib/billing/") for name in files)
         and any(name.startswith("tests/") and name.endswith(".integration.test.mts") for name in files),
         "missing pricing, schema or database test")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", "u32-files", "u33-files", "u34-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
                                      "tests/social-delivery-fixture.ts",
                                      "tests/social-connections-fixture.ts", "src/lib/auth/email-layout.ts",
                                      "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u33.TOOLS | u34.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
    }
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
    sql_source(head)
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def test_copy(head, folder, full):
    # No real database rows, gateway credentials or network access in tests.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, ms.prepare_public, r.app
    try:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = SQL_FILE, migrated, migration_sql, uv.isolated
        ms.prepare_public = lambda save, target, dry=False: need(dry, "app only")
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, ms.prepare_public, r.app = original


def backup(save):
    before = set(save.glob("database.*/unda.dump"))
    u28.backup(save)
    copies = set(save.glob("database.*/unda.dump")) - before
    need(len(copies) == 1, "missing database checkpoint")
    inventory = r.run("pg_restore", "-l", copies.pop())
    tables = ["personal_offers", "offer_payments", "offer_events", "sandbox_checkouts", "visual_credit_ledger"]
    if migrated():
        tables.append("bog_plan_access")
    for table in tables:
        need(("TABLE DATA public " + table + " ").encode() in inventory, "incomplete billing backup")


def check_stage(save, head, target, active):
    u28.check_stage(save, head, target, active)
    if active:
        need(migrated(), "inactive plan migration")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u35-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log")),
        (target, (SQL_FILE, ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                  ".next/server/app/sandbox/pay/route.js", ".next/server/app/payment/bog/[id]/route.js",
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


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u35-" + target.name)
    tests = r.BACKUPS / ("unda-u35-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-u34-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    if mode == "c":
        env = r.environment()
        out("CONFIG", json.dumps({"U35_LIVE": active == target, "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "BOG_READY": r.credentials(True), "MIGRATED": migrated()}, sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = out
    uv.check_app = check_stage
    ms.x.probes = y.x.probes = u34.anonymous_probes
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith(("BOG_", "ZERNIO_", "UNDA_BETA_", "UNDA_REVIEW_", "AUTH_EMAIL_", "SMTP_", "RESEND_"))})
        return checked

    ms.settings = settings
    previous = ms.settings()
    if mode != "rollback":
        need(r.credentials(True), "BOG not configured")
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    applied = migrated()
    out("PLAN_SCHEMA", "applied" if applied else "pending")
    r.sql("""BEGIN READ ONLY;
        SELECT id,email,name,"emailVerified" FROM auth_user LIMIT 0;
        SELECT id,"userId","providerId","accountId",issuer,password,"updatedAt" FROM auth_account LIMIT 0;
        SELECT id,identifier,value,"expiresAt","createdAt" FROM auth_verification LIMIT 0;
        COMMIT;""")
    u33.public_check()
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    need(not os.path.lexists(OLD / SQL_FILE), "migration in baseline")
    if active == target:
        check_stage(save, head, target, True)
        if mode == "rollback":
            # u34 cannot start or reconcile the new plans. Never erase receipts.
            need(r.sql("""SELECT count(*) FROM public.personal_offers WHERE catalog_amount IS NOT NULL AND
                (status IN ('processing','review','refund_pending') OR (status='active' AND ends_at>now()));""") == "0",
                 "current BOG purchases need this release")
            need(r.sql("SELECT count(*) FROM public.bog_plan_access WHERE enabled;") == "0",
                 "disable the account price with e35 before rollback")
            p.g.ready()
            u33.flows_idle()
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK", "SCHEMA_RETAINED")
            return
        seal(save, target, head)
        uv.media_tools()
        u34.anonymous_probes(True)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
    if mode in ("check", "s"):
        u34.anonymous_probes(True)
    out("PREFLIGHT_OK")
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
            r.app = uv.isolated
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
        backup(save)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and migrated() == applied,
             "runtime drift")
        u33.public_check()
        seal(save, target, head)
        u33.flows_idle()
        p.g.ready()
        need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "migration drift")
        if not applied:
            r.sql(migration_sql(head), timeout=300)
        need(migrated(), "plan migration not applied")
        out("SCHEMA_OK", MIGRATION)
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
