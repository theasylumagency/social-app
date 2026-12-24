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
css = 'assets/main.css'
style = b'/assets/main.css?v=cabinet1'
versioned = b'/assets/main.css?v=legal-footer-1'
extra = b"""
/* Keep the legal name and both links clear of the fixed cookie control. */
@media (max-width: 1800px) {
  footer.foot .baseline { padding-bottom: calc(32px + env(safe-area-inset-bottom, 0px)); }
}
@media (max-width: 480px) {
  footer.foot .baseline { flex-direction: column; align-items: flex-start; gap: 10px; }
}
"""
for name in pages | {css}:
    data = (source / name).read_bytes()
    if (stage / name).read_bytes() != data or any((source / (name + ext)).exists() for ext in ('.gz', '.br')):
        raise SystemExit('Unexpected staged or precompressed copy of ' + name)
    if name == css:
        if not data.strip() or extra in data:
            raise SystemExit('Unexpected CSS')
        continue
    if data.count(old) + data.count(new) != 1 or not any(
        b'<div class="baseline">' + line in data for line in (old, new)
    ):
        raise SystemExit('Unexpected copyright markup in ' + name)
    if data.count(style) != 1 or style + b'"' not in data or versioned in data:
        raise SystemExit('Unexpected stylesheet in ' + name)
for name in pages:
    page = stage / name
    page.write_bytes(page.read_bytes().replace(old, new).replace(style, versioned))
(stage / css).write_bytes((source / css).read_bytes() + extra)
for name in files(source):
    before, after = ((root / name).read_bytes() for root in (source, stage))
    if name in pages:
        if after.count(new) != 1 or old in after or after.replace(versioned, style) != before.replace(old, new):
            raise SystemExit('Unexpected HTML diff in ' + name)
    elif name == css:
        if after != before + extra:
            raise SystemExit('Unexpected stylesheet diff')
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
  local page route css_key
  for page in index.html {social,privacy,terms,refunds}/index.html; do
    route=${page%index.html}
    curl --noproxy '*' -fsS --max-time 12 --resolve unda.pro:443:127.0.0.1 "https://unda.pro/${route%/}" \
      -o "$work/check" -w '%{http_code}' | grep -qx 200 || return 1
    cmp -s "$work/check" "$live/$page" || return 1
  done
  css_key=cabinet1
  if grep -qF 'main.css?v=legal-footer-1' "$live/index.html"; then css_key=legal-footer-1; fi
  curl --noproxy '*' -fsS --max-time 12 --resolve unda.pro:443:127.0.0.1 \
    "https://unda.pro/assets/main.css?v=$css_key" -o "$work/check" -w '%{http_code}' | grep -qx 200 || return 1
  cmp -s "$work/check" "$live/assets/main.css" || return 1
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
