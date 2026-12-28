"""Ship the UNDA Social team, production and credit changes together.

bash u28 manifest [local-parent-sha]     offline diff and source validation
bash u28 check                           read-only host, schema and site preflight
bash u28 t                               isolated tests and site rehearsal
bash u28 p                               isolated tests, private build and site copy
bash u28 s                               prepare, back up, migrate, switch and verify
bash u28 v                               verify the active coordinated release
bash u28 d                               limited diagnostics from the local test logs
bash u28 rollback                        restore the uv app, workers and public site

Run server modes as ubuntu on unda-prod-01. The verified parent is mandatory
there. An alternative ancestor is usable only to rehearse a local manifest.
No Nginx, account, beta, payment, publication or credential settings change.
Both migrations are additive. Recovery keeps data, credits and audit history.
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
spec = importlib.util.spec_from_file_location("private_video_release", HERE.with_name("uv.py"))
uv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(uv)
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = ms.BASE = rf.BASE = p.s.BASE = "77abe6cf1a64e4f7c49a620cfa98e08f3fa0556d"
VIDEO = "e0fdcd513994cfd811a63f43b0efa2fae4cc41d8"
OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u28", "u28.py", "u28-files"}
MIGRATIONS = {
    "0059_omni_references.sql": "64a655d59b05e724d87aab8f4f52f2beec0ceb6bb7fded78f7d19978adaa085b",
    "0060_brand_materials.sql": "b42fc0e46c12da92ccb0bdb08e9bcf44c5274e7cbd57e4fc6033fd48672402b1",
}
SQL_FILES = {"db/migrations/" + name for name in MIGRATIONS}
SITE_TOOLS = {"manager.mjs": "teams28.mjs", "manager-check.mjs": "teams28-check.mjs"}
PUBLIC_FILES = {"scripts/public/" + name for name in (
    "policies.mjs", "content27-check.mjs", "video27-check.mjs", *SITE_TOOLS.values(),
)}
REQUIRED = SQL_FILES | PUBLIC_FILES | {
    "src/application/subscriptions/catalog.mjs", "src/infrastructure/omni/index.ts",
    "src/infrastructure/postgres/weekly-video-store.ts", "src/worker/reels.ts",
    "src/infrastructure/postgres/brand-materials-store.ts", "src/application/illustration-reserve.ts",
    "src/application/weekly-planning/editorial.ts", "src/blueprints/social/strategy/council.ts",
    "tests/public-teams28.test.mjs", "tests/google-privacy.test.mjs", "tests/omni-provider.test.mts",
    "tests/weekly-video-production.integration.test.mts", "tests/video-wallet.integration.test.mts",
}
UNIT_TESTS, DB_TESTS = set(uv.UNIT_TESTS), set(uv.DB_TESTS)
ms.PUBLIC_CHANGED = set(p.s.PAGES) | {"assets/main.js"}
ms.PUBLIC_ASSETS = {"assets/main.js", "assets/team.js", "assets/team.css"}


def out(*args):
    p.out("U28", *args)


def public_script(save, target, script, stage, *args):
    return vr.run_public(save, target, SITE_TOOLS[script], stage, *args)


def sql_sources(head):
    for name, fingerprint in MIGRATIONS.items():
        data = r.blob(head, "db/migrations/" + name)
        need(hashlib.sha256(data).hexdigest() == fingerprint, "migration review required " + name)
        need(not re.search(rb"(?im)^\s*(?:\\|BEGIN\s*;|COMMIT\s*;|ROLLBACK\s*;)", data),
             "migration must run inside one transaction " + name)
        yield name, data.decode()


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", BASE, VIDEO)
        r.git("merge-base", "--is-ancestor", VIDEO, head)
    else:
        r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u28-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and (name.startswith(("src/", "tests/")) or name in SQL_FILES | PUBLIC_FILES)
        and Path(name).as_posix() == name and ".." not in Path(name).parts and ".env" not in name
        and name not in r.HOST_OWNED for name in files), "invalid or unsorted u28-files")
    need(REQUIRED <= files, "incomplete release " + str(sorted(REQUIRED - files)))
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    # Include prior weekly and user-upload suites. Nothing from unrelated
    # branches, production databases or model credentials is used for tests.
    previous = set()
    for source in ("vr27-files", "uv-files"):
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
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | TOOLS | {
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
    for name in sorted(y.FILES):
        need(name not in r.HOST_OWNED and
             r.git("--literal-pathspecs", "ls-tree", head, "--", name).startswith(b"100644 blob "),
             "source mode " + name)
    list(sql_sources(head))
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) >= '0059' ORDER BY name"""
UNMIGRATED = """to_regclass('public.brand_material_revisions') IS NULL AND
    NOT EXISTS (SELECT 1 FROM pg_attribute WHERE NOT attisdropped AND
        ((attrelid='public.reel_jobs'::regclass AND attname IN ('photo_id_2','photo_id_3')) OR
         (attrelid='public.weekly_video_production'::regclass AND attname IN ('photo_id','photo_id_2','photo_id_3')))) AND
    NOT EXISTS (SELECT 1 FROM pg_constraint WHERE
        (conrelid, conname) IN (('public.reel_jobs'::regclass,'reel_reference_order'),
                                ('public.weekly_video_production'::regclass,'weekly_reference_order')))"""
MIGRATED = """(SELECT count(*) FROM pg_attribute a JOIN pg_constraint c
     ON c.conrelid=a.attrelid AND c.conkey=ARRAY[a.attnum]
     WHERE c.contype='f' AND c.convalidated AND c.confrelid='public.visual_generations'::regclass AND
     a.atttypid='uuid'::regtype AND NOT a.attisdropped AND NOT a.attnotnull AND
     ((a.attrelid='public.reel_jobs'::regclass AND a.attname IN ('photo_id_2','photo_id_3')) OR
      (a.attrelid='public.weekly_video_production'::regclass AND a.attname IN ('photo_id','photo_id_2','photo_id_3'))))=5 AND
    (SELECT count(*) FROM pg_constraint WHERE contype='c' AND convalidated AND
      (conrelid, conname) IN (('public.reel_jobs'::regclass,'reel_reference_order'),
                              ('public.weekly_video_production'::regclass,'weekly_reference_order')))=2 AND
    (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.brand_material_revisions')
      AND NOT attisdropped AND attnotnull AND (
        (attname IN ('brand_id','actor_id','basis','body') AND atttypid='text'::regtype) OR
        (attname='revision' AND atttypid='integer'::regtype) OR
        (attname='created_at' AND atttypid='timestamptz'::regtype)))=6 AND
    (SELECT count(*) FROM pg_constraint WHERE conrelid=to_regclass('public.brand_material_revisions')
      AND convalidated AND ((contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (brand_id, revision)')
        OR (contype='f' AND confrelid IN ('public.brands'::regclass, 'public.auth_user'::regclass))
        OR contype='c'))=6"""
COLUMNS = """SELECT photo_id,photo_id_2,photo_id_3 FROM public.reel_jobs LIMIT 0;
    SELECT photo_id,photo_id_2,photo_id_3 FROM public.weekly_video_production LIMIT 0;
    SELECT brand_id,revision,actor_id,body,basis,created_at FROM public.brand_material_revisions LIMIT 0;"""


def migrated():
    versions = r.sql(LEDGER + ";").splitlines()
    need(versions in ([], list(MIGRATIONS)), "partial or conflicting migrations after 0058")
    need(r.sql("SELECT " + (MIGRATED if versions else UNMIGRATED) + ";") == "t", "reference or materials schema drift")
    if versions:
        r.sql("BEGIN READ ONLY; " + COLUMNS + " COMMIT;")
    return bool(versions)


def migration_sql(head):
    # ms.integration rehearses the same SQL on a schema-only database. It
    # contains no production rows, including no prior migration ledger rows.
    statements = [
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        "LOCK TABLE reel_jobs, weekly_video_production IN ACCESS EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR NOT ({UNMIGRATED}) OR NOT ({uv.MIGRATED}) "
        f"OR NOT ({vr.MIGRATED}) OR ({weekly.shape(weekly.NEW_EXPR)}) <> 2 THEN "
        "RAISE EXCEPTION 'unexpected base schema'; END IF; END $$;",
    ]
    for name, source in sql_sources(head):
        statements.extend([source, f"INSERT INTO schema_migrations(name) VALUES ('{name}');"])
    statements.extend([
        COLUMNS,
        f"DO $$ BEGIN IF NOT ({MIGRATED}) OR EXISTS (SELECT 1 FROM brand_material_revisions) "
        "OR EXISTS (SELECT 1 FROM reel_jobs WHERE photo_id_2 IS NOT NULL OR photo_id_3 IS NOT NULL) "
        "OR EXISTS (SELECT 1 FROM weekly_video_production WHERE photo_id IS NOT NULL OR "
        "photo_id_2 IS NOT NULL OR photo_id_3 IS NOT NULL) THEN "
        "RAISE EXCEPTION 'invalid reference migration'; END IF; END $$;",
        "COMMIT;",
    ])
    return "\n".join(statements)


def test_copy(head, folder, full):
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app
    try:
        ms.SQL_FILE = "db/migrations/" + next(iter(MIGRATIONS))
        ms.migrated, ms.migration_sql, r.app = migrated, migration_sql, uv.isolated
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = original


def backup(save):
    before = set(save.glob("database.*/unda.dump"))
    applied = migrated()
    vr.backup(save)
    created = set(save.glob("database.*/unda.dump")) - before
    need(len(created) == 1, "missing database checkpoint")
    catalog = r.run("pg_restore", "-l", created.pop())
    tables = ["brand_videos", "brand_video_uploads", "brand_video_chunks", "weekly_video_production",
              "reel_credit_reservations", "reel_jobs", "visual_generations", "visual_credit_ledger"]
    if applied:
        tables.append("brand_material_revisions")
    for table in tables:
        need(("TABLE DATA public " + table + " ").encode() in catalog, "incomplete backup " + table)


def check_stage(save, head, target, active):
    vr.check_stage(save, head, target, active)
    need((target / ".next/server/instrumentation.js").is_file(), "missing scheduler bundle")
    need((target / vr.WORKER).read_bytes() == r.blob(head, vr.WORKER), "worker drift")
    if active:
        need(migrated(), "inactive reference or materials schema")


def baseline_sources():
    p.v.check_sources(OLD, sorted(ms.FILES))
    need(all(not os.path.lexists(OLD / name) for name in SQL_FILES), "migration in baseline")
    for name in uv.SQL_FILES | vr.SQL_FILES | {vr.WORKER, weekly.SQL_FILE, "scripts/public/policies.mjs"}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)


def baseline_database():
    need(ms.im.migrated() and ms.migrated(), "missing baseline schema")
    need(r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0054%';") == weekly.MIGRATION
         and r.sql(weekly.shape(weekly.NEW_EXPR) + ";") == "2", "weekly key schema drift")
    for release in (vr, uv):
        first, last = [name[:4] for name in release.MIGRATIONS]
        names = r.sql(f"SELECT name FROM schema_migrations WHERE left(name,4) BETWEEN '{first}' AND '{last}' ORDER BY name;")
        need(names.splitlines() == list(release.MIGRATIONS) and r.sql("SELECT " + release.MIGRATED + ";") == "t",
             "prior video schema drift " + first)
    out("SCHEMA", "applied" if migrated() else "pending")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u28-" + target.name)
    tests = r.BACKUPS / ("unda-u28-tests-" + target.name)
    if mode == "d":
        for directory, logs in ((tests, ("integration.log", "unit.log", *SITE_TOOLS.values())),
                                (save, ("test.log", "build.log", *SITE_TOOLS.values()))):
            if directory.exists():
                weekly.protected(directory)
                for log in logs:
                    ms.diagnostics(directory / (log + ".log" if log.endswith(".mjs") else log))
        return
    active = r.working(r.WEB)
    out("ACTIVE", active.name, "BASE", OLD.name, "TARGET", target.name)
    need(active in (OLD, target) and target != OLD, "unexpected active release; expected uv or this exact target")
    baseline = r.BACKUPS / ("unda-uv-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "uv checkpoint differs")
    ms.out = y.out = rf.out = out
    ms.public_script = public_script
    ms.check_stage = check_stage
    rf.idle = uv.idle
    previous = ms.settings()
    p.timers(active)
    baseline_database()
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline_sources()
    if active == target:
        check_stage(save, head, target, True)
        ms.verify_public(save, True)
        if mode == "rollback":
            ms.coordinated_switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_PUBLIC_WORKERS_OK", "SCHEMA_RETAINED")
            return
        uv.media_tools()
        ms.x.probes(True)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
    live = p.s.public_root()
    p.s.probe_public(live)
    need("10-წამიანი ვიდეო — 30 კრედიტი" in (live / "social/index.html").read_text() and
         "const videos=Math.floor(total*0.8/30);" in (live / "assets/main.js").read_text(),
         "public site differs from the 30-credit uv baseline")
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
        try:
            r.app = uv.isolated
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
    check_stage(save, head, target, False)
    if not (save / "public.json").exists():
        ms.prepare_public(save, target)
    ms.verify_public(save, False)
    out("PREPARED", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        backup(save)
        baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous, "configuration changed during build")
        ms.verify_public(save, False)
        for name in SQL_FILES:
            need((target / name).read_bytes() == r.blob(head, name), "migration drift " + name)
        if not migrated():
            r.sql(migration_sql(head), timeout=300)
        need(migrated(), "migration not applied")
        out("SCHEMA_OK", *MIGRATIONS)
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
