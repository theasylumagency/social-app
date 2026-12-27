"""Weekly planning update over the 27 December app and copy release.

bash wp27 manifest [equivalent-ancestor]    offline committed source check
bash wp27 check                              read-only host preflight
bash wp27 t                                  isolated DB and unit tests
bash wp27 p                                  isolated DB, unit tests and private build
bash wp27 s                                  prepare, back up, migrate, switch and verify
bash wp27 v                                  verify current app, workers and schema
bash wp27 d                                  limited synthetic test diagnostics
bash wp27 rollback                           restore previous app and workers

Server commands require the exact reviewed parent in git history. The
optional local ancestor is accepted only in manifest mode and must have
the same tree. App-only release. Leave the key expansion and all data
intact on rollback. No site, plan pricing or environment edits.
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
spec = importlib.util.spec_from_file_location("manager_release", HERE.with_name("ms.py"))
ms = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ms)
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = ms.BASE = rf.BASE = p.s.BASE = "3feb8fb7e5fcc740f90699d71ea8422ac6a3e795"
BASE_TREE = "cbe6b37799c152bc184cf2117ef0cb91e53a343d"
OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"wp27", "wp27.py", "wp27-files"}
MIGRATION = "0054_weekly_post_keys.sql"
SQL_FILE = "db/migrations/" + MIGRATION
SQL_SHA256 = "36325ede5faabe3e1b3701b9550499b52e6583ef9cfeca80346abee6fcc1eebf"
FIXTURES = {"tests/" + name + "-fixture.ts" for name in (
    "brand-discovery", "creative", "publication-bundle", "social-delivery", "social-strategy",
    "strategic-integration", "weekly-planning", "weekly-posts", "weekly-preparation", "weekly-sequence",
)}
UNIT_TESTS = set(p.TESTS) | {"tests/" + name + ".test.mts" for name in (
    "cabinet-week", "cabinet-week-ui", "channel-planning", "contextual-notes", "f1-schedule",
    "f1-selection", "team-posts", "visuals", "weekly-held", "weekly-planning", "weekly-posts",
    "weekly-posts-ux", "weekly-preparation", "weekly-sequence", "unbounded-weekly-plan",
)}
DB_TESTS = {"tests/" + name + ".integration.test.mts" for name in (
    "cabinet-week", "contextual-notes", "social-scheduling", "weekly-planning",
)} | {"tests/publication-calendar.test.mts"}


def out(*args):
    p.out("WP27", *args)


def manifest(head, parent=BASE):
    need(r.git("rev-parse", "--verify", parent + "^{tree}").decode().strip() == BASE_TREE, "wrong base tree")
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "wp27-files").decode().splitlines()
    files = set(names)
    need(len(names) == len(files) and all(
        p.s.ALLOWED.fullmatch(name) and (name.startswith(("src/", "tests/")) or name == SQL_FILE)
        and Path(name).as_posix() == name and ".." not in Path(name).parts and name not in r.HOST_OWNED
        for name in files), "invalid file list")
    need({SQL_FILE, "src/lib/brand/week.ts", "src/blueprints/social/weekly-planning/channel-plan.ts",
          "src/blueprints/social/weekly-planning/post-key.ts", "tests/unbounded-weekly-plan.test.mts",
          "tests/social-scheduling.integration.test.mts"} <= files, "incomplete planning release")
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
    y.TOOLS = ms.PRIOR | ms.TOOLS | TOOLS | {"brands.py", "ut27", "ut27.py", "ut27-files"}
    for name in y.FILES | y.TOOLS | p.HELPERS | p.DEPLOY:
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    for name in y.FILES:
        need(name not in r.HOST_OWNED and
             r.git("--literal-pathspecs", "ls-tree", head, "--", name).startswith(b"100644 blob "),
             "source mode " + name)
    need(hashlib.sha256(r.blob(head, SQL_FILE)).hexdigest() == SQL_SHA256, "unreviewed migration")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


# Check both validated predicates. Migration filenames alone cannot
# distinguish a partial change or a manually modified constraint.
OLD_EXPR = "(post_key ~ '^p([1-9]|1[0-5])$'::text)"
NEW_EXPR = """((post_key ~ '^p[1-9][0-9]{0,15}$'::text) AND ((length(post_key) < 17) OR ((post_key COLLATE "C") <= 'p9007199254740991'::text)))"""
LEDGER = "SELECT name FROM public.schema_migrations WHERE name ~ '^[0-9]{4}' AND left(name,4) >= '0054'"


def shape(expr):
    return """SELECT count(*) FROM pg_catalog.pg_constraint
        WHERE contype='c' AND convalidated
          AND (conrelid,conname) IN (
            ('public.weekly_post_assets'::regclass, 'weekly_post_assets_post_key_check'),
            ('public.social_publication_inputs'::regclass, 'social_publication_inputs_post_key_check'))
          AND pg_catalog.pg_get_expr(conbin,conrelid) = $expr$""" + expr + "$expr$"


def migrated():
    versions = r.sql(LEDGER + ";").splitlines()
    need(versions in ([], [MIGRATION]), "conflicting or newer migration")
    need(r.sql(shape(NEW_EXPR if versions else OLD_EXPR) + ";") == "2", "weekly post key constraint drift")
    return bool(versions)


def migration_sql(head):
    body = r.blob(head, SQL_FILE)
    need(hashlib.sha256(body).hexdigest() == SQL_SHA256, "unreviewed migration")
    return "\n".join([
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        "LOCK TABLE weekly_post_assets, social_publication_inputs IN ACCESS EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR ({shape(OLD_EXPR)}) <> 2 THEN "
        "RAISE EXCEPTION 'unexpected base schema'; END IF; END $$;",
        body.decode(),
        f"DO $$ BEGIN IF ({shape(NEW_EXPR)}) <> 2 THEN "
        "RAISE EXCEPTION 'incomplete weekly constraints'; END IF; END $$;",
        f"INSERT INTO schema_migrations(name) VALUES ('{MIGRATION}');",
        "COMMIT;",
    ])


def test_copy(head, tests, full):
    # ms.integration restores just the schema into an empty socket-only
    # database. Exercise the real upgrade there, then test fresh installs
    # separately in the integration tests' private schemas.
    ms.SQL_FILE = SQL_FILE
    ms.migrated = migrated
    ms.migration_sql = migration_sql
    ms.prepare_public = lambda save, target, dry=False: need(dry, "app only")
    ms.test_copy(head, tests, full)


def backup(save):
    # Reuse the standard full dump and restore-read verification. Confirm
    # that the new archive includes data for both affected tables too.
    before = set(save.glob("database.*/unda.dump"))
    ms.im.backup(save, True)
    created = set(save.glob("database.*/unda.dump")) - before
    need(len(created) == 1, "missing database checkpoint")
    catalog = r.run("pg_restore", "-l", created.pop())
    for table in ("weekly_post_assets", "social_publication_inputs"):
        need(("TABLE DATA public " + table + " ").encode() in catalog, "incomplete backup " + table)


def protected(path):
    need(path.resolve() == path and path.is_dir() and path.stat().st_uid == 0
         and not path.stat().st_mode & 0o077, "invalid checkpoint " + path.name)


def check_app(save, head, target, active):
    ms.check_stage(save, head, target, active)
    for route in ("api/weekly-planning/assets/route.js", "api/social/schedules/route.js"):
        need((target / ".next/server/app" / route).is_file(), "missing " + route)
    if active:
        need(migrated(), "inactive weekly migration")


def baseline_sources():
    p.v.check_sources(OLD, sorted(ms.FILES))
    need(not os.path.lexists(OLD / SQL_FILE), "migration already in baseline")
    need((OLD / "scripts/reel-worker.mts").read_bytes() == r.blob(BASE, "scripts/reel-worker.mts"),
         "worker baseline drift")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-wp27-" + target.name)
    tests = r.BACKUPS / ("unda-wp27-tests-" + target.name)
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
    previous = ms.settings()
    p.timers(active)
    need(ms.im.migrated() and ms.migrated(), "missing schema")
    out("KEYS", "expanded" if migrated() else "legacy")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline_sources()
    if active == target:
        check_app(save, head, target, True)
        if mode == "rollback":
            ms.im.switch(save, head, target, False)
            check_app(save, head, target, False)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK", "SCHEMA_RETAINED")
            return
        ms.x.probes(True)
        out("VERIFIED", target.name, "APP_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    out("PREFLIGHT_OK")
    if mode == "check":
        return
    tests.mkdir(mode=0o700, exist_ok=True)
    protected(tests)
    test_copy(head, tests, mode == "t")
    if mode == "t":
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), "missing checkpoint")
        r.TESTS = sorted(UNIT_TESTS)
        r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        m.snapshot_workers(save, target)
    check_app(save, head, target, False)
    out("PREPARED", target.name)
    if mode == "s":
        p.g.ready()
        rf.idle()
        backup(save)
        baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous, "configuration changed during build")
        need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "migration drift")
        if not migrated():
            r.sql(migration_sql(head), timeout=300)
        need(migrated(), "migration not applied")
        out("SCHEMA_OK", MIGRATION)
        ms.im.switch(save, head, target, True)
        try:
            check_app(save, head, target, True)
            need(ms.settings() == previous, "runtime setting drift")
            ms.operator_check(target)
        except BaseException:
            ms.im.switch(save, head, target, False)
            raise
        out("LIVE_OK", target.name, "APP_BETA_WORKERS_OK")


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
