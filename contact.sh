#!/usr/bin/env bash
# Add the operator contact to five static pages. No app, database or Nginx changes.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
cd "$(dirname "$0")"
exec 9>/run/lock/unda-public.lock
flock -n 9
live=/var/www/unda-public/cabinet-a576d4151192
conf=/etc/nginx/sites-enabled/unda-public
[[ -d $live && ! -L $live && $(realpath "$live") == "$live" ]]
[[ $(grep -Fxc "    root $live;" "$conf") == 1 ]]
[[ -z $(find "$live" ! -type f ! -type d -print -quit) ]]
sha256sum -c <<'CHECK'
2e432fde1d5ecaf44b2f3c783f7f965b9a798fc0a6de714bd67d69a444d9b38c  scripts/public/contact-phone.mjs
142c22af415f68c8bef0cc3b54bb6b9aa5d36d421b5ca5796030f56652a3c34a  scripts/public/policies.mjs
CHECK
work=$(mktemp -d /var/www/unda-public/.contact.XXXXXXXX)
stage=$work/site
mkdir "$work/input"
for f in policies.mjs contact-phone.mjs; do install -m 0644 "scripts/public/$f" "$work/input/$f"; done
chmod 0711 "$work"
mkdir "$work/output"
chown unda "$work/output"
# Generate as the unprivileged site account before making any live change.
(cd / && sudo -Hu unda env PATH="$PATH" node "$work/input/contact-phone.mjs" "$live" "$work/output/pages")
cp -a -- "$live" "$stage"
for page in home social privacy terms refunds; do
  file=$page/index.html
  if [[ $page == home ]]; then file=index.html; fi
  install -m 0644 "$work/output/pages/$file" "$stage/$file"
  touch "$stage/$file"
done
(cd "$stage" && sha256sum -c <<'CHECK'
1580db29bccbf05c1b7fabcb005d0d9d9cf0e57b2a0f17a1080c7d449555786d  index.html
3d1df0fb1fdcf6197f4d94d2b967aa9dedd3043a06ce660764a09e17acb7ea6f  privacy/index.html
6b7b44c18fa5b9eb4e2517b5928839ca3a4a6a4ef9237004dd34feb95f380fd5  refunds/index.html
1365caaf2debbe9b55d35ab66d4e28c9609c0eb0d3a5b070b39bfa557f104bf1  social/index.html
4de24e3b3f102c760c735476de2549de0649d9b820c249090e5c42f1eda5c8bd  terms/index.html
CHECK
)
# Prove the only delta is the single operator span on each public page.
python3 - "$live" "$stage" <<'PY'
from pathlib import Path
import sys
a,b=map(Path,sys.argv[1:])
entries=lambda d: {p.relative_to(d) for p in d.rglob('*') if p.is_file()}
expected={Path(r)/'index.html' for r in ('','social','privacy','terms','refunds')}
if entries(a)!=entries(b): raise SystemExit('Changed inventory')
for f in entries(a):
    src,dst=(d/f for d in (a,b))
    if f in expected:
        body=dst.read_bytes()
        fragment='<span>შპს „სააგენტო ასილუმი“ · <a href="tel:+995590903701">+995&nbsp;590&nbsp;90&nbsp;37&nbsp;01</a></span>'.encode()
        if body.count(fragment)!=1 or body.replace(fragment,b'')!=src.read_bytes(): raise SystemExit('Unexpected change')
    elif src.read_bytes()!=dst.read_bytes(): raise SystemExit('Asset mismatch')
PY
probe(){
  local page route file
  for page in home social terms privacy refunds; do
    route=$page; file=$page/index.html
    if [[ $page == home ]]; then route=''; file=index.html; fi
    curl -fsS --max-time 10 --resolve unda.pro:443:127.0.0.1 "https://unda.pro/$route" -o "$work/check" -w '%{http_code}' | grep -qx 200 || return 1
    cmp -s "$work/check" "$live/$file" || return 1
  done
}
exchange(){
  python3 - "$live" "$stage" <<'PY'
import ctypes,os,sys
lib=ctypes.CDLL(None,use_errno=True)
if lib.renameat2(-100,os.fsencode(sys.argv[1]),-100,os.fsencode(sys.argv[2]),2):
    raise OSError(ctypes.get_errno(),'renameat2')
PY
}
probe
echo "UNDA_CONTACT_BACKUP $stage"
inode=$(stat -c %i "$stage")
rollback(){
  if [[ $(stat -c %i "$live") == "$inode" ]]; then
    exchange && probe && echo UNDA_CONTACT_RESTORED
  fi
}
trap rollback EXIT
trap 'exit 1' HUP TERM INT
exchange
probe
trap - EXIT HUP TERM INT
echo UNDA_CONTACT_LIVE_OK
