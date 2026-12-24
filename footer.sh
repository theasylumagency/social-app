#!/usr/bin/env bash
# English legal name in the unda.pro footer. Does not touch the app, payment links or web server config.
set -Eeuo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
trap 'echo "UNDA_FOOTER_STOP line $LINENO" >&2' ERR

stage_pages() {
  python3 -I - "$1" "$2" <<'PY'
from pathlib import Path
import sys

source, stage = map(Path, sys.argv[1:])
pages = {'index.html', 'social/index.html', 'privacy/index.html', 'terms/index.html', 'refunds/index.html'}
old = '<span>© 2026 <a href="/terms">შპს სააგენტო ასილუმი</a></span>'.encode()
new = '<span>© 2026 <a href="/terms">The Asylum Agency LLC</a></span>'.encode()
def files(root):
    return {p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()}

if files(source) != files(stage) or {p for p in files(source) if p.endswith('.html')} != pages:
    raise SystemExit('Unexpected set of public pages or assets')
for name in pages:
    data = (source / name).read_bytes()
    if (stage / name).read_bytes() != data or any((source / (name + ext)).exists() for ext in ('.gz', '.br')):
        raise SystemExit('Unexpected staged or precompressed copy of ' + name)
    if data.count(old) != 1 or b'<div class="baseline">' + old not in data or new in data:
        raise SystemExit('Unexpected copyright markup in ' + name)
for name in pages:
    page = stage / name
    page.write_bytes(page.read_bytes().replace(old, new))
for name in files(source):
    before, after = ((root / name).read_bytes() for root in (source, stage))
    if name in pages:
        if after.count(new) != 1 or old in after or after.replace(new, old) != before:
            raise SystemExit('Unexpected HTML diff in ' + name)
    elif before != after:
        raise SystemExit('Asset mismatch in ' + name)
print('UNDA_FOOTER_STAGED', len(pages))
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
conf=/etc/nginx/sites-enabled/unda-public
public_root() {
  sed -nE 's|^[[:space:]]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[[:space:]]*$|\1|p' "$conf"
}
live=$(public_root)
[[ $live =~ ^/var/www/unda-public/cabinet-[a-f0-9]{12}$ && $(realpath -e "$live") == "$live" ]]
echo "UNDA_FOOTER_TARGET $live"
work=$(mktemp -d /var/www/unda-public/.footer.XXXXXXXX)
stage=$work/site
prepare "$live" "$stage"
probe() {
  local page route
  for page in index.html {social,privacy,terms,refunds}/index.html; do
    route=${page%index.html}
    curl --noproxy '*' -fsS --max-time 12 --resolve unda.pro:443:127.0.0.1 "https://unda.pro/${route%/}" \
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
[[ $(public_root) == "$live" ]]
echo "UNDA_FOOTER_BACKUP $stage"
inode=$(stat -c %i "$stage")
rollback() {
  if [[ $(stat -c %i "$live") == "$inode" ]]; then
    exchange && probe && echo UNDA_FOOTER_RESTORED
  fi
}
trap rollback EXIT
trap 'exit 1' HUP TERM INT
exchange
probe
[[ $(public_root) == "$live" ]]
trap - EXIT HUP TERM INT
echo UNDA_FOOTER_LIVE_OK
