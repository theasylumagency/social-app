"""Closed beta invitations for u65. Same one-address, 30-minute policy as m34.

bash m65 status
bash m65 invite   # interactive email SHA-256, not a shell argument
bash m65 inspect  # read only
bash m65 close    # retain verified member only
"""
import hashlib
import json
from pathlib import Path
import re
import sys
import types

HERE = Path(__file__).resolve().parent
PARENT = "05c86e981cc9dabe6e53aa9c031c4b5f4e9f7272"
HELPER = "801675fcd54015149b60872e2560a54fcb9d0538460d95ada686734692c45b4e"


def load():
    path = HERE / "m34.py"
    data = path.read_bytes()
    if path.resolve() != path or hashlib.sha256(data).hexdigest() != HELPER:
        raise RuntimeError("helper")
    mod = types.ModuleType("members")
    mod.__file__ = str(path)
    exec(compile(data, str(path), "exec"), mod.__dict__)
    return mod


def checked_release(m, r):
    root = r.working(r.WEB)
    r.validate(root)
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    m.require(re.fullmatch("[0-9a-f]{40}", head) and root == r.ROOT / head[:12], "WRONG_RELEASE")
    save = r.BACKUPS / ("unda-u65-" + root.name)
    m.protected(save)
    m.require(m.trusted(save / "commit") == head.encode(), "WRONG_CHECKPOINT")
    proof = json.loads(m.trusted(save / "u65-ready.json"))
    m.require(proof["head"] == head and proof["app"] == PARENT, "WRONG_CHECKPOINT")
    for name in ("m65", "m65.py", "u65-files", "u65.py", "m34.py", "u34-files", *m.APP):
        path = HERE / name
        m.require(path.resolve() == path and path.read_bytes() == r.blob(head, name), "CHECKOUT_DRIFT")
    m.require(m.APP <= set((HERE / "u34-files").read_text().splitlines()), "INCOMPLETE_RELEASE")
    for name in (".next/BUILD_ID", ".next/server/app/beta/login/route.js",
                 ".next/server/app/(auth)/login/page.js", *m.APP):
        live = root / name
        m.protected(live, False)
        body = live.read_bytes()
        m.require(live.is_file() and proof[name] == hashlib.sha256(body).hexdigest(), "WRONG_BUILD")
        if name in m.APP:
            m.require(body == r.blob(head, name), "RELEASE_DRIFT")
    return root, save


if __name__ == "__main__":
    try:
        m = load()
        m.release = lambda r: checked_release(m, r)
        m.main()
    except Exception as exc:
        print("M65 STOP", str(exc) if "m" in globals() and isinstance(exc, m.Stop) else "HOST_CHECK_FAILED")
        sys.exit(1)
