"""Exercise the release cleanup against a disposable local tree only.

Run with python3 -I -B test_retention.py.
"""

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest


VERSIONS = range(40, 50)
GENERATED = (".next", "node_modules")


def commit(version):
    return hashlib.sha256(f"fixture-u{version}".encode()).hexdigest()[:40]


def key(version):
    return commit(version)[:12]


def put(path, content, mode=0o600):
    path.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
    path.write_text(content, encoding="utf-8")
    path.chmod(mode)


def snapshot(root):
    # Do not follow links, even when a fixture points back into this tree.
    result = {}
    for path in root.rglob("*"):
        mode = path.lstat().st_mode
        content = os.readlink(path) if path.is_symlink() else path.read_bytes() if path.is_file() else None
        result[path.relative_to(root)] = (mode, content)
    return result


class RetentionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="unda-retention-test-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.root = self.base / "releases"
        self.backups = self.base / "backups"
        self.root.mkdir(mode=0o700)
        self.backups.mkdir(mode=0o700)
        self.busy = set()
        self.run_cycle = runpy.run_path(str(Path(__file__).with_name("retention.py")))["run_cycle"]
        self.run_cycle.__globals__.update(
            OWNER=os.getuid(), BACKUPS=self.backups, ROOT=self.root,
            active=lambda: key(49), busy=lambda: self.busy.copy(),
            health=lambda: None, verify_dump=lambda _: None, anchored=lambda: contextlib.chdir(self.root),
        )
        for version in VERSIONS:
            self.make_release(version)
        # An unrelated tree, including a plausible release without a receipt.
        for name in ("unrelated", key(77), ".keep"):
            for artifact in GENERATED:
                put(self.root / name / artifact / "sentinel", name)
        put(self.base / "outside" / "sentinel", "untouched")
        (self.root / key(78)).symlink_to(self.base / "outside", target_is_directory=True)

    def release(self, version):
        return self.root / key(version)

    def backup(self, version):
        return self.backups / f"unda-u{version}-{key(version)}"

    def receipt(self, version):
        return self.backup(version) / f"u{version}-ready.json"

    def make_release(self, version):
        release = self.release(version)
        backup = self.backup(version)
        release.mkdir(mode=0o700)
        backup.mkdir(mode=0o700)
        # mkdir(parents=True) would create intermediate directories with
        # the login user's umask. Match the private release fixture instead.
        for artifact in GENERATED:
            (release / artifact).mkdir(mode=0o700)
        build = f"build-id-{version}"
        package = '{"name":"fixture","version":"1.0.0"}'
        for name in ("package.json", "package-lock.json", "node_modules/next/package.json"):
            put(release / name, package)
        put(release / ".next/BUILD_ID", build)
        put(release / ".next/server/page.js", "generated")
        put(release / "src/server.ts", f"source {version}")
        put(release / ".env.local", f"private {version}")
        put(release / ".next-other", "unrelated")
        put(release / "notes", "preserve")
        put(backup / "commit", commit(version))
        put(backup / "previous", str(self.release(version - 1)))
        put(backup / ".backup-only", "preserve")
        put(self.receipt(version), json.dumps({
            "head": commit(version), "app": commit(version - 1),
            ".next/BUILD_ID": hashlib.sha256(build.encode()).hexdigest(),
        }))

    def cycle(self, apply=False):
        cwd = Path.cwd()
        with contextlib.redirect_stdout(io.StringIO()):
            self.run_cycle(apply)
        self.assertEqual(Path.cwd(), cwd)

    def assert_pruned_only(self, before, versions):
        removed = {
            (self.release(version) / artifact).relative_to(self.base)
            for version in versions for artifact in GENERATED
        }
        expected = {p: data for p, data in before.items() if not any(p.is_relative_to(d) for d in removed)}
        self.assertEqual(snapshot(self.base), expected)

    def test_dry_run_writes_nothing(self):
        before = snapshot(self.base)
        self.cycle()
        self.assertEqual(snapshot(self.base), before)

    def test_apply_keeps_five_and_verification_baseline_and_preserves_source_backups_and_side_files(self):
        before = snapshot(self.base)
        self.cycle(True)
        self.assert_pruned_only(before, range(40, 44))
        after = snapshot(self.base)
        self.cycle(True)
        self.assertEqual(snapshot(self.base), after)

    def test_busy_release_is_skipped(self):
        self.busy.add(key(42))
        before = snapshot(self.base)
        self.cycle(True)
        self.assert_pruned_only(before, {40, 41, 43})

    def test_group_writable_artifact_protects_the_whole_release(self):
        (self.release(42) / "node_modules").chmod(0o770)
        before = snapshot(self.base)
        self.cycle(True)
        self.assert_pruned_only(before, {40, 41, 43})

    def test_broken_receipt_protects_the_older_chain(self):
        proof = self.receipt(43)
        data = json.loads(proof.read_text())
        data["head"] = commit(77)
        put(proof, json.dumps(data))
        before = snapshot(self.base)
        with self.assertRaisesRegex(RuntimeError, "broken ancestry"):
            self.cycle(True)
        self.assertEqual(snapshot(self.base), before)

    def test_missing_receipt_stops_traversal(self):
        self.receipt(42).unlink()
        before = snapshot(self.base)
        self.cycle(True)
        self.assert_pruned_only(before, [43])

    def test_generated_directory_symlinks_do_not_touch_targets(self):
        outside = self.base / "outside"
        for artifact in GENERATED:
            source = self.release(42) / artifact
            target = outside / artifact
            source.rename(target)
            source.symlink_to(target, target_is_directory=True)
        before = snapshot(outside)
        self.cycle(True)
        self.assertEqual(snapshot(outside), before)
        for artifact in GENERATED:
            self.assertTrue((self.release(42) / artifact).is_symlink())

    def test_nested_symlinks_are_never_followed(self):
        outside = self.base / "outside"
        (self.release(42) / "node_modules/link").symlink_to(outside, target_is_directory=True)
        before = snapshot(outside)
        self.cycle(True)
        self.assertEqual(snapshot(outside), before)


    def test_no_recent_restore_target_may_be_incomplete(self):
        (self.release(44) / ".next/BUILD_ID").write_text("unexpected")
        before = snapshot(self.base)
        with self.assertRaisesRegex(RuntimeError, "unrecognized build"):
            self.cycle(True)
        self.assertEqual(snapshot(self.base), before)

    def test_unknown_lockfile_or_build_id_skipped(self):
        put(self.release(42) / "package-lock.json", "another version")
        put(self.release(43) / ".next/BUILD_ID", "unrecorded build")
        before = snapshot(self.base)
        self.cycle(True)
        self.assert_pruned_only(before, {40, 41})

    def test_busy_on_recheck(self):
        scans = iter([set(), {key(43)}, {key(43)}, {key(43)}, {key(43)}])
        self.run_cycle.__globals__["busy"] = lambda: next(scans)
        before = snapshot(self.base)
        self.cycle(True)
        self.assert_pruned_only(before, {40, 41, 42})

    def test_corrupt_dump_or_health_failure_stops_before_deletion(self):
        def fail(*_):
            raise RuntimeError("blocked")
        for hook in ["health", "verify_dump"]:
            state = self.run_cycle.__globals__
            saved = state[hook]
            state[hook] = fail
            before = snapshot(self.base)
            with self.assertRaisesRegex(RuntimeError, "blocked"):
                self.cycle(True)
            self.assertEqual(snapshot(self.base), before)
            state[hook] = saved

    def test_archive_check_requires_critical_tables_and_no_db_target(self):
        functions = runpy.run_path(str(Path(__file__).with_name("retention.py")))
        verify = functions["verify_dump"]
        log = []
        verify.__globals__.update(OWNER=os.getuid(), command=lambda *args, **kw: log.append(args) or "")
        archive = self.backup(49) / "database.fixture/unda.dump"
        put(archive, "fixture")
        with self.assertRaisesRegex(RuntimeError, "incomplete archive"):
            verify(self.backup(49))
        catalog = "\n".join("TABLE DATA public " + t + " owner" for t in
                             ["schema_migrations", "auth_user", "brands", "facebook_spaces"])
        verify.__globals__["command"] = lambda *args, **kw: log.append(args) or catalog
        with contextlib.redirect_stdout(io.StringIO()):
            verify(self.backup(49))
        self.assertEqual(log[-1], ("pg_restore","--exit-on-error","--file=/dev/null",archive))
        self.assertEqual(len(log), 3)


if __name__ == "__main__":
    unittest.main()
