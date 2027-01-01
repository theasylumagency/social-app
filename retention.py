"""Retire reproducible UNDA build output only along the live deployment ancestry."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import socket
import stat
import subprocess
import sys

ROOT = Path("/srv/unda/releases")
BACKUPS = Path("/var/backups")
OWNER = 0
# The fifth predecessor is needed to run the fourth predecessor's own
# verification procedure after four consecutive rollback operations.
KEEP = 6
MIB = 1024**2
SERVICE = "unda-accounts.service"
ARTIFACTS = (".next", "node_modules")
KEY = r"[0-9a-f]{12}"
REV = r"[0-9a-f]{40}"


def need(condition, label):
    if not condition:
        raise RuntimeError(label)


def log(*args):
    print("RETENTION", *args, flush=True)


def command(*args, timeout=60):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=timeout)


def safe(path, directory=False):
    info = path.lstat()
    return ((stat.S_ISDIR if directory else stat.S_ISREG)(info.st_mode)
            and info.st_uid == OWNER and not info.st_mode & 0o022
            and path.resolve() == path.absolute())


def read(path):
    need(safe(path) and path.stat().st_size <= 4 * MIB, "unsafe metadata")
    return path.read_bytes()


@contextlib.contextmanager
def anchored():
    # /srv/unda belongs to the service user. Pin its root-owned child for all
    # mutations. Do not re-resolve an absolute release path for deletion.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    here = os.open(".", flags)
    fd = os.open("/", flags)
    try:
        for part, uid in (("srv", 0), ("unda", pwd.getpwnam("unda").pw_uid), ("releases", 0)):
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
            info = os.fstat(fd)
            need(info.st_uid == uid and not info.st_mode & 0o022, "unsafe ancestor")
        os.fchdir(fd)
        need(Path.cwd() == ROOT and safe(Path("."), True), "release root")
        yield
    finally:
        os.fchdir(here)
        os.close(here)
        os.close(fd)


def active():
    path = Path(command("systemctl", "show", SERVICE, "-p", "WorkingDirectory", "--value").strip())
    need(path.parent == ROOT and re.fullmatch(KEY, path.name), "unknown active directory")
    return path.name


def health():
    command("systemctl", "is-active", "--quiet", SERVICE)
    status = command("curl", "-q", "--max-time", "8", "--noproxy", "*",
                     "--resolve", "app.unda.pro:443:127.0.0.1", "-s", "-o", "/dev/null",
                     "-w", "%{http_code}", "https://app.unda.pro/login")
    need(status == "200", "login probe")


def busy():
    # Include stopped and timer-triggered units as well as loaded services.
    units = {row.split()[0] for row in command("systemctl", "list-units", "--all", "--plain",
             "--no-pager", "--no-legend", "--type=service").splitlines() if row.strip()}
    units.update(row.split()[0] for row in command("systemctl", "list-unit-files", "unda*.service",
                 "--no-pager", "--no-legend").splitlines() if row.strip() and "@" not in row.split()[0])
    need(SERVICE in units, "missing service")
    refs = command("systemctl", "show", "--value", "--no-pager", "-p", "WorkingDirectory",
                   "-p", "RootDirectory", "-p", "ExecStart", "--", *sorted(units)).splitlines()
    for entry in list(ROOT.parent.iterdir()) + list(ROOT.iterdir()):
        if entry.is_symlink():
            refs.append(os.path.realpath(entry))
        if entry.name.startswith((".ms-", "offers.")) and entry.is_dir():
            refs.append(os.path.realpath(entry / "node_modules"))
    for row in Path("/proc/self/mountinfo").read_text().splitlines():
        refs.extend(row.split()[3:5])
    for proc in Path("/proc").glob("[0-9]*"):
        for name in ("cwd", "exe", "root"):
            with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                refs.append(os.readlink(proc / name))
        with contextlib.suppress(FileNotFoundError, ProcessLookupError):
            for fd in (proc / "fd").iterdir():
                with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                    refs.append(os.readlink(fd))
            with (proc / "maps").open(errors="replace") as maps:
                refs.extend(line for line in maps if str(ROOT) in line)
    for folder in ("/etc/nginx/sites-enabled", "/etc/cron.d"):
        for item in Path(folder).glob("*"):
            if item.is_file():
                refs.append(item.read_text(errors="replace"))
    refs += [os.path.realpath(path) for path in refs if path.startswith("/srv/unda/") and "\n" not in path]
    return set(re.findall(re.escape(str(ROOT)) + "/(" + KEY + ")", "\n".join(refs)))


def ancestry(current):
    # Only trust numbered application checkpoints joined by both the full
    # commit and the recorded previous release. No mtime-based inference.
    need(safe(BACKUPS, True), "backup directory")
    key, expected, seen = current, None, set()
    while True:
        need(key not in seen, "cyclic ancestry")
        seen.add(key)
        matches = [p for p in BACKUPS.glob("unda-u*-" + key)
                   if re.fullmatch(r"unda-u[0-9]+-" + key, p.name)]
        if not matches:
            return
        need(len(matches) == 1, "duplicate receipt")
        save = matches[0]
        need(safe(save, True) and not save.stat().st_mode & 0o077, "unsafe checkpoint")
        proof = save / (save.name.split("-")[1] + "-ready.json")
        if not os.path.lexists(proof):
            return
        record = json.loads(read(proof))
        head, parent = record["head"], record["app"]
        need(re.fullmatch(REV, head) and re.fullmatch(REV, parent) and head[:12] == key
             and (expected is None or expected == head) and read(save / "commit").decode().strip() == head
             and read(save / "previous").decode().strip() == str(ROOT / parent[:12]), "broken ancestry")
        yield key, record, save
        key, expected = parent[:12], parent


def manifests(key):
    return tuple(hashlib.sha256(read(Path(key) / name)).digest()
                 for name in ("package.json", "package-lock.json"))


def complete(key, record):
    release = Path(key)
    need(safe(release, True), "release directory")
    for part in ARTIFACTS:
        path = release / part
        need(safe(path, True) and path.stat().st_dev == release.stat().st_dev, "artifact directory")
    digest = hashlib.sha256(read(release / ".next/BUILD_ID")).hexdigest()
    need(digest == record.get(".next/BUILD_ID", record.get("BUILD_ID")), "unrecognized build")
    need(safe(release / "node_modules/next/package.json"), "next dependency")
    return manifests(key)


def plan(chain, in_use):
    need(len(chain) >= KEEP, "short ancestry")
    retained = {complete(key, record) for key, record, _ in chain[:KEEP]}
    eligible, skipped, retired = [], 0, 0
    for key, record, _ in chain[KEEP:]:
        if key in in_use:
            skipped += 1
            continue
        try:
            if safe(Path(key), True) and not any(os.path.lexists(Path(key) / p) for p in ARTIFACTS):
                retired += 1
                continue
            need(complete(key, record) in retained, "distinct dependencies")
            eligible.append((key, record))
        except (RuntimeError, OSError):
            skipped += 1
    log("ANCESTORS", len(chain), "KEPT", KEEP, "BUSY_OR_UNVERIFIED", skipped,
        "ALREADY_RETIRED", retired, "ELIGIBLE", len(eligible))
    return eligible, retained


def verify_dump(checkpoint):
    # Decode the entire latest archive to a sink. Never connect to PostgreSQL.
    copies = list(checkpoint.glob("database.*/unda.dump"))
    need(copies and all(safe(p.parent, True) and safe(p) for p in copies), "missing archive")
    latest = max(copies, key=lambda path: path.stat().st_mtime_ns)
    catalog = command("pg_restore", "-l", latest)
    need(all("TABLE DATA public " + name + " " in catalog for name in
             ("schema_migrations", "auth_user", "brands", "facebook_spaces")), "incomplete archive")
    command("pg_restore", "--exit-on-error", "--file=/dev/null", latest, timeout=300)
    log("DUMP_DECODE_OK", latest.stat().st_size, "bytes")


def run_cycle(apply=False):
    need(shutil.rmtree.avoids_symlink_attacks, "requires fd-based rmtree")
    with anchored():
        current = active()
        health()
        chain = list(ancestry(current))
        in_use = busy()
        candidates, preserved = plan(chain, in_use)
        verify_dump(chain[0][2])
        initial = shutil.disk_usage(".").free
        log("LIVE", current, "FREE_MIB", initial // MIB)
        if not apply:
            paths = [Path(k) / p for k, _ in candidates for p in ARTIFACTS]
            usage = command("du", "-sxB1", "--", *paths, timeout=300) if paths else ""
            log("DRY_RUN_ONLY", "CANDIDATE_MIB", sum(int(row.split()[0]) for row in usage.splitlines()) // MIB)
            return
        done = 0
        for key, receipt in candidates:
            need(active() == current and Path.cwd() == ROOT, "release changed")
            if key in busy():
                log("NOW_BUSY", key)
                continue
            need(complete(key, receipt) in preserved, "manifest drift")
            fd = os.open(key, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
            try:
                need(os.path.samestat(os.fstat(fd), Path(key).lstat()), "directory drift")
                for asset in ARTIFACTS:
                    shutil.rmtree(asset, dir_fd=fd)
                os.fsync(fd)
            finally:
                os.close(fd)
            done += 1
            log("REMOVED_BUILD_OUTPUT", key)
        need(active() == current and Path.cwd() == ROOT, "release changed")
        for key, record, _ in chain[:KEEP]:
            complete(key, record)
        health()
        final = shutil.disk_usage(".").free
        log("HEALTH_OK", "RETIRED", done, "NET_MIB", (final-initial)//MIB,
            "FREE_MIB", final//MIB, "LOW_SPACE" if final < 15*1024*MIB else "SPACE_OK")


def main():
    os.umask(0o077)
    os.environ.update(PATH="/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL="C")
    need(socket.gethostname().split(".")[0] == "unda-prod-01" and os.geteuid() == 0, "wrong host")
    need(sys.argv[1:] in ([], ["inspect"], ["apply"]), "arguments")
    fd = os.open("/run/lock/unda-public.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+") as lock:
        info = os.fstat(fd)
        need(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
             "untrusted lock")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("SKIP_DEPLOYMENT_IN_PROGRESS")
            return
        run_cycle(sys.argv[1:] == ["apply"])


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        log("STOP", str(exc) if type(exc) is RuntimeError else type(exc).__name__,
            getattr(exc, "errno", None))
        sys.exit(1)
