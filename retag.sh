#!/usr/bin/env bash
# Run in the reviewed checkout with sudo bash retag.sh <SHA prefix>.
# Replaces only two identical JS files and the five static cache keys.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 077
trap 'echo "RETAG_STOP line $LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
[[ $# == 1 && $1 =~ ^[a-f0-9]{12,40}$ ]]
exec 9>/run/lock/unda-public.lock
flock -n 9
script=$(realpath -e "$0")
repo=$(dirname "$script")
source_git(){ sudo -Hu ubuntu git -C "$repo" "$@"; }
pin=283dbbf30b32
checkpoint=/var/backups/unda-analytics-$pin
app=/srv/unda/releases/$pin
site=/var/www/unda-public/cabinet-$pin
file=unda-analytics.js
pages=(index.html social/index.html privacy/index.html terms/index.html refunds/index.html)
base=$(cat "$checkpoint/commit")
head=$(source_git rev-parse --verify HEAD)
parent=$(source_git rev-parse --verify "$head^")
[[ $head == "$1"* && $base == "$pin"* ]]
source_git merge-base --is-ancestor "$base" "$parent"
source_git show "$head:retag.sh" | cmp - "$script"
source_git diff --quiet "$base" "$head" -- . ':(exclude)retag.sh' ':(exclude)public/unda-analytics.js' ':(exclude)tests/*'
check_release(){
  [[ $(systemctl show -p WorkingDirectory --value unda-accounts.service) == "$app" ]]
  systemctl is-active --quiet unda-accounts.service
  cmp "$checkpoint/next-public" /etc/nginx/sites-enabled/unda-public
  cmp "$checkpoint/next-site" /etc/nginx/sites-enabled/unda-sandbox
}
check_release
backup=$(mktemp -d /var/backups/unda-retag.XXXXXXXX)
echo "RETAG_BACKUP $backup"
printf '%s\n' "$parent" "$head" > "$backup/commits"
source_git show "$base:public/$file" > "$backup/base.js"
source_git show "$parent:public/$file" > "$backup/old.js"
source_git show "$head:public/$file" > "$backup/new.js"
node --check "$backup/new.js"
python3 - "$backup" "$checkpoint" "$app" "$site" "${pages[@]}" <<'PY'
from pathlib import Path
from hashlib import sha256
from base64 import b64encode
import re, sys
backup, checkpoint, app, site = map(Path,sys.argv[1:5])
manifest = {line[68:]:line[:64] for line in (checkpoint/'next-static').read_text().splitlines() if line[64:68]=='  ./'}
def regular(path):
    if path.resolve()!=path or not path.is_file() or path.stat().st_nlink!=1:
        raise SystemExit('Unexpected path '+str(path))
    if any((path.parent/(path.name+s)).exists() for s in ('.gz','.br')):
        raise SystemExit('Precompressed asset '+str(path))
    return path.read_bytes()
base, old, new = [regular(backup/(s+'.js')) for s in ('base','old','new')]
def digest(data): return sha256(data).hexdigest()
asset='unda-analytics.js'
if digest(base)!=manifest[asset] or not new.strip(): raise SystemExit('Unexpected pinned script')
def styles(code): return re.findall(rb'<style>(.*?)</style>',code,re.S)
css=styles(base)
if len(css)!=1 or styles(old)!=css or styles(new)!=css: raise SystemExit('Consent CSS changed')
allowed=b"'sha256-"+b64encode(sha256(css[0]).digest())+b"'"
if allowed not in (checkpoint/'next-public').read_bytes(): raise SystemExit('Unapproved CSS')
for name, path in [('app',app/'public'/asset),('site',site/asset)]:
    current=regular(path)
    if current!=old: raise SystemExit('Live JS differs from reviewed parent: '+name)
    (backup/name).write_bytes(current)
def key(code): return b'/unda-analytics.js?v='+digest(code)[:12].encode()
for i, path in enumerate(sys.argv[5:]):
    html=regular(site/path)
    if html.count(key(old))!=1 or digest(html.replace(key(old),key(base)))!=manifest[path]:
        raise SystemExit('Unexpected static markup: '+path)
    (backup/('old-'+str(i))).write_bytes(html)
    (backup/('new-'+str(i))).write_bytes(html.replace(key(old),key(new)))
PY
targets=("$app/public/$file" "$site/$file")
before=(app site)
after=(new.js new.js)
for i in "${!pages[@]}"; do
  targets+=("$site/${pages[i]}")
  before+=("old-$i")
  after+=("new-$i")
done
replace_one(){
  local src=$1 dest=$2 tmp
  tmp=$(mktemp "$(dirname "$dest")/.retag.XXXXXXXX") || return 1
  cp "$src" "$tmp" && chown --reference="$dest" "$tmp" && chmod --reference="$dest" "$tmp" && mv -Tf "$tmp" "$dest"
}
fetch(){
  local host=$1 path=$2 expected=$3
  curl --noproxy '*' --resolve "$host:443:127.0.0.1" -fsS --max-time 10 \
    "https://$host/$path" -o "$backup/probe" -w '%{http_code}' | grep -qx 200 &&
    cmp -s "$backup/probe" "$backup/$expected"
}
probe(){
  local which=$1 version route i
  version=$(sha256sum "$backup/$which.js" | cut -c1-12) || return 1
  fetch app.unda.pro "$file" "$which.js" || return 1
  fetch unda.pro "$file?v=$version" "$which.js" || return 1
  for i in "${!pages[@]}"; do
    route=${pages[i]%index.html}
    fetch unda.pro "${route%/}" "$which-$i" || return 1
  done
}
rollback(){
  local rc=$? failed=0 i
  trap - EXIT ERR HUP INT TERM
  set +e
  for i in "${!targets[@]}"; do replace_one "$backup/${before[i]}" "${targets[i]}" || failed=1; done
  probe old || failed=1
  if ((failed)); then echo "RETAG_RESTORE_CHECK $backup" >&2; else echo RETAG_ROLLED_BACK; fi
  exit "$rc"
}
probe old
check_release
for i in "${!targets[@]}"; do cmp "${targets[i]}" "$backup/${before[i]}"; done
trap rollback EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
for i in "${!targets[@]}"; do replace_one "$backup/${after[i]}" "${targets[i]}"; done
probe new
check_release
trap - EXIT ERR HUP INT TERM
echo "RETAG_OK ${head:0:12}"
