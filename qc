#!/bin/bash
""":"
exec sudo python3 -I -B "$0" "$@"
":"""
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
    check(mode == "c" and len(sys.argv) <= 2)
    spec = importlib.util.spec_from_file_location("release", Path(__file__).resolve().with_name("u59.py"))
    u = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(u)
    head = u.r.git("rev-parse", "--verify", "HEAD").decode().strip()
    check(head=="8fe2edee4c13027cf2c6533bb18b036d109da6d2")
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
    # Run the pinned helper in memory. Only return condition counts or
    # classified failures. Never overwrite the deployed TS file.
    source = u.r.blob(head,"src/experiments/editorial-verification.mts").decode()
    source = source.replace('from "../','from "./src/')
    source = source.replace("    const before = counts(run, posts)", r"""
    requireState(mode==="c" && posts.payload.outlineFacts?.version===1)
    const time = posts.payload.outlineFacts.reviewedAt
    const prior = await c.query("SELECT payload->'previous' AS body FROM weekly_planning_events WHERE run_id=$1 AND kind='outline-facts-snapshot'",[id])
    requireState(prior.rowCount===1)
    const original = prior.rows[0].body
    const cards = outlineSources(fresh, original, time)
    const claim = original.ideaBank.flatMap(b=>b.components.claims).filter(k=>k.type==="other")
    const known = fresh.payload.basis.payload
    const pages = known.sources.filter(s=>s.url && /^https?:\/\/(www\.)?rodo\.ge(\/|$)/i.test(s.url))
    const full = pages.map(s=>s.text).join(" ")
    const prepared = [known.understanding?.business, known.presentation?.title, known.presentation?.headline,known.presentation?.summary].join(" ")
    const detect = t=>[/დაეხმარ|ეხმარ|გეხმარ|დაგეხმარ|შეგვიძლია დაგეხ|კონსულტა|მოგეხმარ|დახმარ/iu,/შე[ვგ]?არჩ|არჩევ|შერჩევ|ვარჩევ|გირჩევ/iu,/ვალიკო|valiko/iu,/საქმ|სამუშაო|ამოცან|გასაკეთებ/iu,/ბოსტა|მეზობ|ნაკვეთ/iu,/ფართობ|ჰექტარ|კვადრატ/iu,/მიწა|მიწის|ნიადაგ/iu,/კულტივატ|მოტობლოკ/iu,/პირად|შეტყობინ|კომენტარ|მოგვწერ/iu,/კონკრეტულ|ზუსტ|შესაფერის|მოდელ/iu,/ონლაინ|ჩატ|ვებგვერდ|საიტ/iu,/ფოტო|სურათ|გამოგზავნ/iu].reduce((n,r,i)=>n+(r.test(t)?2**i:0),0)
    const labels = ["a","b","c","d","e","f","g","h","i","j"]
    const info = {cards:cards.length, pages:pages.length, count:claim.length, full:detect(full), claim:detect(claim.map(c=>c.text).join(" ")), prepared:detect(prepared), words:claim.map(c=>c.text).join(" ").length,
      still: Number(JSON.stringify(original.outline)===JSON.stringify(posts.payload.outline)),
      sameBank: Number(JSON.stringify(original.ideaBank)===JSON.stringify(posts.payload.ideaBank)),
      specialist:preparationView(run,posts.payload,[]).filter(t=>t.owner==="specialist").length,
      facts:posts.payload.outlineFacts.decisions.length,
      choices:posts.payload.outlineFacts.decisions.reduce((n,d)=>n*3+(d.disposition==="internal"?1:d.disposition==="omit"?2:0),0)}
    cards.forEach((a,i)=>{info[labels[i]]=detect(a.excerpt)})
    Object.assign(report,info)
    await c.query("COMMIT")
    return
    const before = counts(run, posts)""")
    node = shutil.which("node")
    transform = subprocess.run([node,"-e","process.stdout.write(require('esbuild').transformSync(require('fs').readFileSync(0,'utf8'),{loader:'ts',format:'esm',target:'es2022'}).code)"],
        user="unda", group="unda", extra_groups=[], cwd=target,timeout=15,
        env={"PATH":os.environ["PATH"]},input=source.encode(), capture_output=True, check=True)
    result = subprocess.run(
        [node,"--import","tsx","--input-type=module","-e",transform.stdout.decode()],
        user="unda", group="unda", extra_groups=[], cwd=target, timeout=600,
        env={"PATH": os.environ["PATH"], "NODE_ENV": "production", "PGUSER":"unda", "UNDA_OUTLINE_CHECK": mode},
        input=json.dumps(config).encode(), capture_output=True)
    report = json.loads(result.stdout)
    check(isinstance(report, dict) and len(report) <= 46)
    check(all(k.isascii() and k.isalpha() and len(k) <= 32 and type(v) is int and 0 <= v < 1000000
              for k, v in report.items()))
    print("S59", "STOP" if result.returncode else "OK", json.dumps(report, sort_keys=True), flush=True)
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
