#!/usr/bin/env bash
# Static unda.pro release. Does not touch the app, payment links or web server config.
set -Eeuo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
trap 'echo "UNDA_COPYRIGHT_STOP line $LINENO" >&2' ERR

stage_pages() {
  python3 -I - "$1" "$2" <<'PY'
from hashlib import sha256
from pathlib import Path
import sys

source, stage = map(Path, sys.argv[1:])
originals = {
    'index.html': 'c65c213b62d5e3ed6775c68cbc95b5e381f6e48790ca25709c1a34b049e68853',
    'social/index.html': '0787e608069b07989131c4f18953bac898dc2b05c3a1575da2953f8fd625aaea',
    'terms/index.html': '660a25344536584040964055eb5c393f50729d2cb4b6970eb9f9909a99806f56',
    'privacy/index.html': 'e00d7d92230d928fde65a5cb6f84ad8e68143e4c5d798e48d5b254f522b66673',
    'refunds/index.html': '36ca134bc2d942311d873215468f1a7974fbf76114beabbe598e49a531700a02',
}
old = '<span>© 2026 UNDA</span>'.encode()
new = '<span>© 2026 <a href="/terms">შპს სააგენტო ასილუმი</a></span>'.encode()
def files(root):
    return {p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()}

if files(source) != files(stage):
    raise SystemExit('Staged files differ from production')
if {p for p in files(source) if p.endswith('.html')} != set(originals):
    raise SystemExit('Unexpected set of public pages')
for name, digest in originals.items():
    data = (source / name).read_bytes()
    if sha256(data).hexdigest() != digest or (stage / name).read_bytes() != data:
        raise SystemExit('Unexpected version of ' + name)
    if any((source / (name + ext)).exists() for ext in ('.gz', '.br')):
        raise SystemExit('Precompressed copy of ' + name)
    if data.count(old) != 1 or b'<div class="baseline">' + old not in data or new in data:
        raise SystemExit('Unexpected copyright markup in ' + name)
for name in originals:
    page = stage / name
    page.write_bytes(page.read_bytes().replace(old, new))
for name in files(source):
    before, after = ((root / name).read_bytes() for root in (source, stage))
    if name in originals:
        if after.count(new) != 1 or old in after or after.replace(new, old) != before:
            raise SystemExit('Unexpected HTML diff in ' + name)
    elif before != after:
        raise SystemExit('Asset mismatch in ' + name)
print('UNDA_COPYRIGHT_STAGED', len(originals))
PY
}

# Also usable offline against an exact copy of the five pages and their assets.
prepare() {
  [[ -d $1 && ! -L $1 && ! -e $2 && ! -L $2 ]]
  [[ -z $(find "$1" ! -type f ! -type d -print -quit) ]]
  cp -a -- "$1" "$2"
  stage_pages "$1" "$2"
}
if [[ $# == 3 && $1 == --stage ]]; then
  prepare "$2" "$3"
  exit 0
fi
[[ $# == 0 && $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
exec 9>/run/lock/unda-public.lock
flock -n 9
live=/var/www/unda-public/cabinet-a576d4151192
conf=/etc/nginx/sites-enabled/unda-public
[[ $(realpath "$live") == "$live" && $(grep -Fxc "    root $live;" "$conf") == 1 ]]
work=$(mktemp -d /var/www/unda-public/.copyright.XXXXXXXX)
stage=$work/site
prepare "$live" "$stage"
probe() {
  local page route
  for page in index.html {social,privacy,terms,refunds}/index.html; do
    route=${page%index.html}
    curl -fsS --max-time 12 --resolve unda.pro:443:127.0.0.1 "https://unda.pro/${route%/}" \
      -o "$work/check" -w '%{http_code}' | grep -qx 200 || return 1
    cmp -s "$work/check" "$live/$page" || return 1
  done
}
exchange() {
  python3 -I - "$live" "$stage" <<'PY'
import ctypes, os, sys
lib = ctypes.CDLL(None, use_errno=True)
if lib.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
    raise OSError(ctypes.get_errno(), 'renameat2')
PY
}
probe
echo "UNDA_COPYRIGHT_BACKUP $stage"
inode=$(stat -c %i "$stage")
rollback() {
  if [[ $(stat -c %i "$live") == "$inode" ]]; then
    exchange && probe && echo UNDA_COPYRIGHT_RESTORED
  fi
}
trap rollback EXIT
trap 'exit 1' HUP TERM INT
exchange
probe
trap - EXIT HUP TERM INT
echo UNDA_COPYRIGHT_LIVE_OK
