"""Team profiles, private rehearsal and a read-only activity report.

bash u62 manifest [local-parent]   verify the committed app-only diff
bash u62 c | check                 status or read-only preflight
bash u62 t | p                     isolated suites or private production build
bash u62 s | v | d | rollback      deploy, verify, diagnose or return to u61

bash u62 a                         count activity before Jan 12, 2027, Tbilisi time

Rollback restores the u61 application and retains all profile events.
Both directions keep the u35 schema, discount policy and all purchases.
The shared deployment lock also serializes the separate price management tool.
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
spec = importlib.util.spec_from_file_location("studio_release", HERE.with_name("u61.py"))
u61 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u61)
u60 = u61.u60
u59 = u60.u59
u58 = u59.u58
u57 = u58.u57
u56 = u57.u56
u55 = u56.u55
u54 = u55.u54
u53 = u54.u53
u52 = u53.u52
u51 = u52.u51
u50 = u51.u50
u49 = u50.u49
u48 = u49.u48
u47 = u48.u47
u46 = u47.u46
u45 = u46.u45
u44 = u45.u44
u43 = u44.u43
u42 = u43.u42
u41 = u42.u41
u40 = u41.u40
u39 = u40.u39
u38 = u39.u38
u37 = u38.u37
u36 = u37.u36
u35 = u36.u35
u34 = u35.u34
u33, u29, u28, uv = u34.u33, u34.u29, u34.u28, u34.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "04629cf265f96f4c77792a4f3e34b25d0fea15ce"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u62", "u62.py", "u62-files"}
MIGRATION = "0062_unda_team_profiles.sql"
SQL_FILE = "db/migrations/" + MIGRATION
SQL_SHA256 = "4a52d9d1eb36297a9b026fe464a6032161d0296ef4ab11aa50db212ff7877ef7"
UNIT_TESTS, DB_TESTS = set(u61.UNIT_TESTS), set(u61.DB_TESTS)
# Keep u35's ledger check for its own version and check the entire later suffix here.
u35.LEDGER = """SELECT name FROM public.schema_migrations
    WHERE left(name,4)='0061' ORDER BY name"""
LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) >= '0062' ORDER BY name"""
OLD_SHAPE = """to_regclass('public.unda_team_profile_events') IS NULL
    AND to_regclass('public.unda_team_profile_edits') IS NULL"""
NEW = """EXISTS (
    SELECT FROM pg_class c WHERE c.oid=to_regclass('public.unda_team_profile_events')
      AND c.relkind='r' AND c.relpersistence='p'
      AND NOT EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee=0)
      AND EXISTS (SELECT FROM pg_constraint WHERE conrelid=c.oid AND contype='p' AND convalidated
                  AND pg_get_constraintdef(oid)='PRIMARY KEY (run_id)')
      AND (SELECT count(*) FROM pg_constraint WHERE conrelid=c.oid AND contype='c' AND convalidated)=6
      AND EXISTS (SELECT FROM pg_index WHERE indrelid=c.oid AND indisunique AND indisvalid
                  AND indexrelid=to_regclass('public.unda_team_profile_edits')
                  AND indkey::text='2 3 6' AND indpred IS NOT NULL)
      AND (SELECT array_agg(attname::text || ':' || format_type(atttypid,atttypmod) ||
                CASE WHEN attnotnull THEN '!' ELSE '' END ORDER BY attnum)
             FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)
          = ARRAY['run_id:uuid!','owner_user_id:text!','member_id:text!','created_at:timestamp with time zone!',
                  'expected_revision:integer!','revision:integer!','decision:text!',
                  'previous_name:character varying(60)','previous_skills:character varying(400)',
                  'name:character varying(60)','skills:character varying(400)'])"""


def out(*args):
    p.out("U62", *args)


def migrated():
    versions = r.sql(LEDGER + ";").splitlines()
    need(versions in ([], [MIGRATION]), "conflicting migration after 0061")
    need(r.sql("SELECT " + (NEW if versions else OLD_SHAPE) + ";") == "t", "team schema drift")
    return bool(versions)


def sql_source(head):
    source = r.blob(head, SQL_FILE)
    need(hashlib.sha256(source).hexdigest() == SQL_SHA256, "unreviewed team migration")
    return source.decode()


def migration_sql(head):
    # The disposable cluster has the production schema and an empty ledger.
    return "\n".join([
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE public.schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR NOT ({OLD_SHAPE}) OR NOT ({u35.NEW}) THEN "
        "RAISE EXCEPTION 'unexpected base schema'; END IF; END $$;",
        sql_source(head),
        f"INSERT INTO public.schema_migrations(name) VALUES ('{MIGRATION}');",
        f"DO $$ BEGIN IF NOT ({NEW}) OR EXISTS (SELECT FROM public.unda_team_profile_events) THEN "
        "RAISE EXCEPTION 'unexpected team schema'; END IF; END $$;",
        "COMMIT;",
    ])


def test_copy(head, folder, full):
    # ms.integration applies this SQL only to its socket-only, empty copy.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, ms.prepare_public, r.app
    try:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = SQL_FILE, migrated, migration_sql, uv.isolated
        ms.prepare_public = lambda save, target, dry=False: need(dry, "app only")
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, ms.prepare_public, r.app = original


def backup(save, applied):
    before = set(save.glob("database.*/unda.dump"))
    u35.backup(save)
    copies = set(save.glob("database.*/unda.dump")) - before
    need(len(copies) == 1, "missing database checkpoint")
    if applied:
        inventory = r.run("pg_restore", "-l", copies.pop())
        need(b"TABLE DATA public unda_team_profile_events " in inventory, "incomplete team backup")


def activity():
    # This fixed, read-only report also works after the next release. No profile
    # values or account identifiers leave Postgres. Include members with zero runs.
    members = """materials business market buyer specialist brand independent growth strategy results
        editor creative facebook instagram linkedin photographer illustrator writer director edit art
        camera generation sound review""".split()
    cutoff = "2027-01-12 00:00:00+04"
    rows = json.loads(r.sql(f"""BEGIN READ ONLY; SET LOCAL statement_timeout='15s';
        SELECT coalesce(json_object_agg(member_id, counts), '{{}}'::json)
        FROM (SELECT member_id, ARRAY[
                count(*), count(*) FILTER (WHERE decision='edited'),
                count(*) FILTER (WHERE decision='edited' AND name IS DISTINCT FROM previous_name),
                count(*) FILTER (WHERE decision='edited' AND skills IS DISTINCT FROM previous_skills),
                count(*) FILTER (WHERE decision='unchanged'), count(*) FILTER (WHERE decision='rejected'),
                count(*) FILTER (WHERE decision='conflict')] AS counts
              FROM public.unda_team_profile_events WHERE created_at < TIMESTAMPTZ '{cutoff}'
              GROUP BY member_id) AS activity;
        COMMIT;"""))
    need(isinstance(rows, dict) and set(rows) <= set(members) and
         all(isinstance(values, list) and len(values) == 7 and all(type(n) is int and n >= 0 for n in values)
             for values in rows.values()), "unexpected team aggregate")
    out("ACTIVITY_BEFORE", cutoff, "ALL_ACCOUNTS")
    out("MEMBER opportunities edits name_changes skills_changes unchanged rejected conflicts")
    for member in members:
        out(member, *rows.get(member, [0] * 7))


def failure_names(report):
    """TAP in isolated DB tests, Node's spec reporter in the private build."""
    seen = set()
    for line in report.splitlines():
        name = re.match(r"^\s*(?:not ok \d+ - |[✖×] )(.+)$", line)
        where = re.search(r"\b((?:src|tests|scripts)/[\w./()\[\]-]+:\d+(?::\d+)?)\b", line)
        if where:
            label = where.group(1)
        elif name and name.group(1) != "failing tests:":
            label = re.sub(r"\s*\([\d.]+ms\)$", "", name.group(1))
            # Never echo user data, assertions, HTTP messages or terminal codes.
            if re.search(r"[@=\x00-\x1f\x7f]|://|\w{40,}", label):
                continue
        else:
            continue
        label = label[:134]
        if label not in seen:
            yield label
            seen.add(label)
        if len(seen) >= 12:
            return


def diagnostics(log):
    if not log.is_file():
        return
    weekly.protected(log.parent)
    need(log.resolve() == log and log.stat().st_uid == 0 and not log.stat().st_mode & 0o022,
         "unsafe test report")
    for name in failure_names(log.read_text(errors="replace")):
        out("FAILED", name)


def stage_task(*args, **kwargs):
    # A failed stage has not yet been renamed to its permanent checkpoint.
    # Report names directly from its root-owned test output before unwinding.
    try:
        return uv.isolated(*args, **kwargs)
    except RuntimeError:
        if args[:4] == ("node", "--import", "tsx", "--test") and "out" in kwargs:
            stream = kwargs["out"]
            stream.flush()
            log = Path(stream.name)
            if log.name == "test.log" and log.parent.parent == r.BACKUPS:
                diagnostics(log)
        raise


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u62-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and Path(name).as_posix() == name and ".." not in Path(name).parts
        and ".env" not in name and name not in r.HOST_OWNED and (
            name == SQL_FILE or
            name.startswith("src/") and name.endswith((".ts", ".tsx", ".mjs", ".mts", ".css")) or
            name.startswith("tests/") and name.endswith((".mts", ".ts", ".mjs", ".tsx"))
        ) for name in files), "invalid or unsorted u62-files")
    need({SQL_FILE, "src/infrastructure/postgres/team-profile.ts", "tests/team-profile.integration.test.mts"} <= files
         and any(name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx"))
                 for name in files),
         "missing team profile source, migration or regression test")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", "u32-files", "u33-files", "u34-files", "u35-files", "u36-files", "u37-files", "u38-files", "u39-files", "u40-files", "u41-files", "u42-files", "u43-files", "u44-files", "u45-files", "u46-files", "u47-files", "u48-files", "u49-files", "u50-files", "u51-files", "u52-files", "u53-files", "u54-files", "u55-files", "u56-files", "u57-files", "u58-files", "u59-files", "u60-files", "u61-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
                                      "tests/publication-bundle-fixture.ts", "tests/weekly-preparation-fixture.ts",
                                      "tests/social-delivery-fixture.ts",
                                      "tests/social-connections-fixture.ts", "src/lib/auth/email-layout.ts",
                                      "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u33.TOOLS | u34.TOOLS | u35.TOOLS | u36.TOOLS | u37.TOOLS | u38.TOOLS | u39.TOOLS | u40.TOOLS | u41.TOOLS | u42.TOOLS | u43.TOOLS | u44.TOOLS | u45.TOOLS | u46.TOOLS | u47.TOOLS | u48.TOOLS | u49.TOOLS | u50.TOOLS | u51.TOOLS | u52.TOOLS | u53.TOOLS | u54.TOOLS | u55.TOOLS | u56.TOOLS | u57.TOOLS | u58.TOOLS | u59.TOOLS | u60.TOOLS | u61.TOOLS | TOOLS | {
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
    need(u35.SQL_FILE.encode() in regular and "tests/team-profile.integration.test.mts" in DB_TESTS
         and "tests/paid-continuation.integration.test.mts" in DB_TESTS
         and "tests/cabinet-research-studio-ui.test.mts" in UNIT_TESTS
         and "tests/channel-research.test.mts" in UNIT_TESTS
         and {"tests/studio-meta.test.mts", "tests/studio-path.test.mts", "tests/studio-receipt.test.mts"} <= UNIT_TESTS
         and "tests/bog-plans.integration.test.mts" in DB_TESTS and "tests/bog-plans-ui.test.mts" in UNIT_TESTS,
         "missing regression coverage")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def check_stage(save, head, target, active):
    u35.check_stage(save, head, target, active)
    need((target / u35.SQL_FILE).read_bytes() == r.blob(BASE, u35.SQL_FILE), "u35 migration drift")
    need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "team migration drift")
    if active:
        need(migrated(), "missing team schema")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u62-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log")),
        (target, (u35.SQL_FILE, SQL_FILE, ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                  ".next/server/app/cabinet/brand/route.js", ".next/server/app/cabinet/experiment/route.js",
                  ".next/server/app/api/meta/trial/route.js", ".next/server/app/api/meta/callback/route.js",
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
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c", "a"), "action")
    if mode == "a":
        activity()
        return
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u62-" + target.name)
    tests = r.BACKUPS / ("unda-u62-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-u61-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    prior_proof = baseline / "u61-ready.json"
    need(prior_proof.resolve() == prior_proof and prior_proof.is_file()
         and prior_proof.stat().st_uid == 0 and not prior_proof.stat().st_mode & 0o077, "u61 receipt")
    prior = json.loads(prior_proof.read_text())
    need(prior["head"] == BASE and prior["app"] == u61.BASE and prior["public"] == u33.PUBLIC
         and set(prior["unit"]) <= UNIT_TESTS and set(prior["database"]) <= DB_TESTS
         and prior[".next/BUILD_ID"] == hashlib.sha256((OLD / ".next/BUILD_ID").read_bytes()).hexdigest(),
         "u61 build drift or dropped tests")
    if mode == "c":
        env = r.environment()
        out("CONFIG", json.dumps({"U62_LIVE": active == target, "PROD_NODE":env.get("NODE_ENV")=="production", "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "BOG_READY": r.credentials(True), "PLAN_SCHEMA": u35.migrated(),
                                  "MIGRATED": migrated()}, sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = out
    uv.check_app = check_stage
    ms.x.probes = y.x.probes = u34.anonymous_probes
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith(("BOG_", "ZERNIO_", "UNDA_BETA_", "UNDA_REVIEW_", "AUTH_EMAIL_", "SMTP_", "RESEND_"))})
        checked["_discount_checkpoint"] = u36.pricing_checkpoint()
        return checked

    ms.settings = settings
    previous = ms.settings()
    if mode != "rollback":
        need(r.credentials(True), "BOG not configured")
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    need(u35.migrated(), "missing u35 plan schema")
    applied = migrated()
    out("PLAN_SCHEMA_OK", "TEAM_SCHEMA", "applied" if applied else "pending")
    r.sql("""BEGIN READ ONLY;
        SELECT id,email,name,"emailVerified" FROM auth_user LIMIT 0;
        SELECT id,"userId","providerId","accountId",issuer,password,"updatedAt" FROM auth_account LIMIT 0;
        SELECT id,identifier,value,"expiresAt","createdAt" FROM auth_verification LIMIT 0;
        COMMIT;""")
    u40.site_check(u41.BASE)
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    need((OLD / u35.SQL_FILE).read_bytes() == r.blob(BASE, u35.SQL_FILE), "baseline plan schema drift")
    need(not os.path.lexists(OLD / SQL_FILE), "team migration in baseline")
    if active == target:
        check_stage(save, head, target, True)
        if mode == "rollback":
            # Never strand credit reservations by returning to a version
            # that does not understand orders in progress.
            r.sql("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM weekly_planning_events
               WHERE kind='studio-order' AND payload->>'state'='working') THEN
               RAISE EXCEPTION 'Private production still active'; END IF; END $$;""")
            # Restore only services and application code, never overwrite rows.
            seal(save, target, head)
            uv.idle()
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
            r.app = stage_task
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
        backup(save, applied)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated()
             and migrated() == applied,
             "runtime drift")
        u40.site_check(u41.BASE)
        seal(save, target, head)
        u33.flows_idle()
        p.g.ready()
        need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "migration drift")
        need(ms.settings() == previous, "runtime drift before switch")
        if not applied:
            r.sql(migration_sql(head), timeout=300)
        need(migrated(), "team migration not applied")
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
