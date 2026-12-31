"""Review the one paused draft. 'c' checks without inference, 'r' applies once."""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import resource
import shutil
import socket
import subprocess
import sys


def check(ok):
    if not ok:
        raise RuntimeError("precondition")


def run(mode):
    check(mode in ("c", "r") and len(sys.argv) <= 2)
    spec = importlib.util.spec_from_file_location("release", Path(__file__).resolve().with_name("u59.py"))
    u = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(u)
    head = u.r.git("rev-parse", "--verify", "HEAD").decode().strip()
    u.manifest(head)
    target = u.r.ROOT / head[:12]
    save = u.r.BACKUPS / ("unda-u59-" + target.name)
    check(u.r.working(u.r.WEB) == target)
    u.check_stage(save, head, target, True)
    u.seal(save, target, head)

    # Run the sealed copy as the application user. No credentials in argv,
    # console output, temporary files, or the privileged process environment.
    env = u.r.environment()
    keep = {"DATABASE_URL", "BILLING_MODE", "OPENAI_POST_PLANNER_MODEL", "OPENAI_PLANNING_MODEL"}
    check(env.get("OPENAI_API_KEY") and env.get("SOCIAL_STUDIO_ENABLED") != "false")
    if mode == "r":
        keep.add("OPENAI_API_KEY")
    config = {name: env[name] for name in keep if env.get(name)}
    result = subprocess.run(
        [shutil.which("node"), "--import", "tsx", "src/experiments/editorial-verification.mts"],
        user="unda", group="unda", extra_groups=[], cwd=target, timeout=600,
        env={"PATH": os.environ["PATH"], "NODE_ENV": "production", "UNDA_OUTLINE_CHECK": mode},
        input=json.dumps(config).encode(), capture_output=True)
    report = json.loads(result.stdout)
    check(isinstance(report, dict) and len(report) <= 32)
    check(all(k.isascii() and k.isalpha() and len(k) <= 32 and type(v) is int and 0 <= v < 1000000
              for k, v in report.items()))
    print("Q59", "STOP" if result.returncode else "OK", json.dumps(report, sort_keys=True), flush=True)
    sys.exit(1 if result.returncode else 0)


if __name__ == "__main__":
    os.umask(0o077)
    os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    try:
        check(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
              and socket.gethostname().split(".")[0] == "unda-prod-01")
        with open("/run/lock/unda-public.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            run(sys.argv[1] if len(sys.argv) > 1 else "c")
    except Exception as exc:
        print("Q59 STOP", type(exc).__name__)
        sys.exit(1)
