"""Closed-pilot video production, based on the 27 December weekly release.

bash vr27 manifest [equivalent-local-ancestor]  compare committed source
bash vr27 check                                host preflight
bash vr27 t                                    isolated PostgreSQL + unit tests
bash vr27 p                                    tests and private production build
bash vr27 s                                    prepare, back up, migrate and switch
bash vr27 v                                    verify app, site, schema and workers
bash vr27 d                                    limited diagnostics
bash vr27 rollback                             restore previous app, site and workers

Rollback keeps all records, reservations and settlements. Refuse to switch
while a video or a balance reservation is active. No access, publication,
billing provider or public site configuration changes.
"""
import fcntl
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import resource
import socket
import sys

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("weekly_release", HERE.with_name("wp27.py"))
weekly = importlib.util.module_from_spec(spec)
spec.loader.exec_module(weekly)
ms, r, p, m, y, rf, need = weekly.ms, weekly.r, weekly.p, weekly.m, weekly.y, weekly.rf, weekly.need
BASE = ms.BASE = rf.BASE = p.s.BASE = "1e20f1c703da74b33ee98d8a853d8d3aecb53b21"
BASE_TREE = "e16b127f99c500607420fdcbe350355c4650fa25"
OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"vr27", "vr27.py", "vr27-files"}
MIGRATIONS = {
    "0055_video_credits.sql": "1af1be86c2c6304f8fd840a1c40f3714e52be34d355e6874174b7d572427116f",
    "0056_weekly_video_production.sql": "38411db7d930fc8f9f1ff2e75f1f1fc0edaecea7252e46682831d57af8588495",
}
SQL_FILES = {"db/migrations/" + name for name in MIGRATIONS}
WORKER = "scripts/reel-worker.mts"
ms.PUBLIC_CHANGED = {"social/index.html", "terms/index.html"}
PUBLIC_TOOLS = {"manager.mjs": "video27.mjs", "manager-check.mjs": "video27-check.mjs"}
PUBLIC_FILES = {"scripts/public/" + name for name in (
    "policies.mjs", "content27.mjs", "content27-check.mjs", *PUBLIC_TOOLS.values(),
)}
run_public = ms.public_script
check_stage = ms.check_stage
FIXTURES = weekly.FIXTURES | {"tests/omni-fixtures.mts", "scripts/omni/preview.mts"}
UNIT_TESTS = weekly.UNIT_TESTS | set(ms.rr.TESTS) | {"tests/" + name + ".test.mts" for name in (
    "creative-large-week", "weekly-cadence-ui", "credit-controls", "credit-cost", "visual-source",
    "omni-preview", "reel-ui", "facebook-reel", "channel-actions", "channel-view",
)}
DB_TESTS = weekly.DB_TESTS | {"tests/visual-wallet.test.mts"} | {
    "tests/" + name + ".integration.test.mts" for name in (
        "reels", "manager-credits", "channel-flow", "channel-store", "visual-pilot", "video-wallet",
    )
}


def out(*args):
    p.out("VR27", *args)


def public_script(save, target, script, stage, *args):
    return run_public(save, target, PUBLIC_TOOLS[script], stage, *args)


def sql_sources(head):
    for name, expected in MIGRATIONS.items():
        source = r.blob(head, "db/migrations/" + name)
        need(hashlib.sha256(source).hexdigest() == expected, "unreviewed migration " + name)
        yield name, source.decode()


def manifest(head, parent=BASE):
    need(r.git("rev-parse", "--verify", parent + "^{tree}").decode().strip() == BASE_TREE, "wrong base tree")
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "vr27-files").decode().splitlines()
    files = set(names)
    need(len(names) == len(files) and all(
        p.s.ALLOWED.fullmatch(name) and (name.startswith(("src/", "tests/")) or name in SQL_FILES or name in PUBLIC_FILES or name == WORKER)
        and Path(name).as_posix() == name and ".." not in Path(name).parts and name not in r.HOST_OWNED
        for name in files), "invalid file list")
    need(SQL_FILES | PUBLIC_FILES | {WORKER, "src/infrastructure/postgres/visual-credit-store.ts",
        "src/infrastructure/postgres/reel-store.ts", "src/infrastructure/postgres/video-credit-store.ts",
        "src/infrastructure/postgres/weekly-video-store.ts", "tests/video-wallet.integration.test.mts"} <= files, "incomplete video release")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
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
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | TOOLS | {"brands.py", "ut27", "ut27.py", "ut27-files"}
    for name in y.FILES | y.TOOLS | p.HELPERS | p.DEPLOY:
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    for name in y.FILES:
        need(name not in r.HOST_OWNED and
             r.git("--literal-pathspecs", "ls-tree", head, "--", name).startswith(b"100644 blob "),
             "source mode " + name)
    list(sql_sources(head))
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


# Validate both schema and ledger. An unknown newer patch or a partly
# applied release must be reconciled separately, never overwritten.
LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) >= '0055' ORDER BY name"""
UNMIGRATED = """to_regclass('public.weekly_video_production') IS NULL AND
    to_regclass('public.reel_credit_reservations') IS NULL AND
    NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.visual_credit_ledger'::regclass
        AND attname='video_job_id' AND NOT attisdropped)"""
MIGRATED = """to_regclass('public.weekly_video_production') IS NOT NULL AND
    to_regclass('public.reel_credit_reservations') IS NOT NULL AND
    EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.weekly_video_pending')
        AND indrelid=to_regclass('public.weekly_video_production') AND indisvalid) AND
    (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.weekly_video_production')
        AND NOT attisdropped AND attname IN ('id','owner_id','brand_id','week_start','due_date','run_id',
            'revision_id','post_key','fingerprint','title','concept','goal','fallback','format','credits',
            'state','job_id','renewal_at','renewal_confirmed','check_after','approved_at'))=21 AND
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.visual_credit_ledger'::regclass
        AND attname='video_job_id' AND atttypid='uuid'::regtype AND NOT attisdropped) AND
    (SELECT count(*) FROM pg_constraint WHERE conrelid='public.visual_credit_ledger'::regclass
        AND convalidated AND conname IN ('visual_credit_ledger_reason_check','visual_credit_ledger_check')
        AND pg_get_constraintdef(oid) LIKE '%video_success%')=2 AND
    (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled IN ('O','A') AND
        (tgrelid,tgname) IN (('public.reel_jobs'::regclass,'release_reel_credits'),
            ('public.reel_movies'::regclass,'settle_reel_credits')))=2 AND
    EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.visual_credit_video_once')
        AND indrelid='public.visual_credit_ledger'::regclass AND indisunique AND indisvalid)"""


def migrated():
    versions = r.sql(LEDGER + ";").splitlines()
    need(versions in ([], list(MIGRATIONS)), "partial or conflicting video migrations")
    predicate = MIGRATED if versions else UNMIGRATED
    need(r.sql("SELECT " + predicate + ";") == "t", "video schema drift")
    return bool(versions)


def migration_sql(head):
    # The same transaction is rehearsed against an empty clone of the live
    # schema. No pre-existing plan may be opted in by a schema change.
    sql = [
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR NOT ({UNMIGRATED}) OR ({weekly.shape(weekly.NEW_EXPR)}) <> 2 THEN "
        "RAISE EXCEPTION 'unexpected base schema'; END IF; END $$;",
    ]
    for name, source in sql_sources(head):
        sql.extend([source, f"INSERT INTO schema_migrations(name) VALUES ('{name}');"])
    sql.extend([
        f"DO $$ BEGIN IF NOT ({MIGRATED}) OR EXISTS (SELECT 1 FROM reel_credit_reservations) "
        "OR EXISTS (SELECT 1 FROM weekly_video_production) THEN "
        "RAISE EXCEPTION 'invalid video migration'; END IF; END $$;",
        "COMMIT;",
    ])
    return "\n".join(sql)


def test_copy(head, folder, full):
    # ms.test_copy imports only the DDL. The temporary cluster has no live
    # records, network access, provider credentials or production socket.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql
    try:
        ms.SQL_FILE = "db/migrations/" + next(iter(MIGRATIONS))
        ms.migrated = migrated
        ms.migration_sql = migration_sql
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql = original


def backup(save):
    previous = set(save.glob("database.*/unda.dump"))
    weekly.backup(save)
    created = set(save.glob("database.*/unda.dump")) - previous
    need(len(created) == 1, "database checkpoint")
    catalog = r.run("pg_restore", "-l", created.pop())
    for table in ("reel_jobs", "reel_movies", "visual_credit_ledger", "visual_generations",
                  "cabinet_week_versions", "weekly_planning_runs", "weekly_post_batches"):
        need(("TABLE DATA public " + table + " ").encode() in catalog, "incomplete backup " + table)


def check_app(save, head, target, active):
    check_stage(save, head, target, active)
    need((target / WORKER).read_bytes() == r.blob(head, WORKER), "worker drift")
    if active:
        need(migrated(), "inactive video schema")


def baseline_sources():
    p.v.check_sources(OLD, sorted(ms.FILES))
    need(all(not os.path.lexists(OLD / name) for name in SQL_FILES), "migration in baseline")
    for name in (weekly.SQL_FILE, WORKER, "scripts/public/policies.mjs"):
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)


reel_idle = rf.idle


def video_idle():
    # Also runs after the worker heartbeat has disappeared, before the web
    # restart and on rollback. Previous code cannot see reserved video funds.
    reel_idle()
    need(r.sql("SELECT count(*) FROM reel_credit_reservations;") == "0", "unsettled video credits")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-vr27-" + target.name)
    tests = r.BACKUPS / ("unda-vr27-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-wp27-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    ms.out = y.out = rf.out = out
    ms.public_script = public_script
    ms.check_stage = check_app
    previous = ms.settings()
    p.timers(active)
    need(ms.im.migrated() and ms.migrated(), "missing baseline schema")
    need(r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0054%';") == weekly.MIGRATION
         and r.sql(weekly.shape(weekly.NEW_EXPR) + ";") == "2", "weekly key schema drift")
    out("VIDEO_SCHEMA", "applied" if migrated() else "pending")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline_sources()
    if active == target:
        check_app(save, head, target, True)
        ms.verify_public(save, True)
        if mode == "rollback":
            rf.idle = video_idle
            ms.coordinated_switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_PUBLIC_WORKERS_OK", "SCHEMA_RETAINED")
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
    weekly.protected(tests)
    test_copy(head, tests, mode == "t")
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
        reel_idle()
        backup(save)
        baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous, "configuration changed during build")
        for name in SQL_FILES:
            need((target / name).read_bytes() == r.blob(head, name), "migration drift")
        if not migrated():
            r.sql(migration_sql(head), timeout=300)
        need(migrated(), "migration not applied")
        out("SCHEMA_OK", *MIGRATIONS)
        rf.idle = video_idle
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
