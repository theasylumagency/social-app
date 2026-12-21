#!/bin/bash
# Install the cabinet model credential locally on the intended machine only.
# Usage from the reviewed worktree: sudo bash provision.sh <12-char revision>
set -Eeuo pipefail
umask 077
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin:/sbin
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
[[ $# == 1 && $1 =~ ^[a-f0-9]{12,40}$ ]]
repo=$(dirname "$(realpath -e "$0")")
source_git(){ sudo -Hu ubuntu git -C "$repo" "$@"; }
head=$(source_git rev-parse HEAD)
[[ $head == "$1"* ]]
source_git show "$head:provision.sh" | cmp - "$0"
exec 9>/run/lock/unda-public.lock
flock -n 9
base=/etc/unda-social
envfile=$base/openai.env
svc=unda-accounts.service
drop=/etc/systemd/system/$svc.d
conf=$drop/60-social.conf
site=/etc/nginx/sites-enabled/unda-sandbox
release=$(systemctl show -p WorkingDirectory --value "$svc")
[[ $release =~ ^/srv/unda/releases/[a-f0-9]{12}$ && -f $release/src/infrastructure/postgres/cabinet-studio-store.ts ]]
[[ -f $site && ! -L $site && ! -L $drop && ! -e $conf && ! -L $conf && ! -L $base ]]
cmp "$site" "$release/scripts/auth/accounts.conf"
systemctl is-active --quiet "$svc"
has_key(){
  local pid
  pid=$(systemctl show -p MainPID --value "$svc")
  [[ $pid =~ ^[1-9][0-9]*$ && -r /proc/$pid/environ ]] || return 2
  grep -zqE '^OPENAI_API_KEY=[^[:space:]]' "/proc/$pid/environ"
}
if has_key; then echo UNDA_ALREADY_CONFIGURED; exit 1; else [[ $? == 1 ]]; fi
[[ -e $base ]] || install -d -m 0700 -o root -g root "$base"
[[ -d $base && $(stat -c '%u:%a' "$base") == 0:700 ]]
tmp=$(mktemp -d /run/unda-model.XXXXXXXX)
tool=$tmp/openai-platform-api-key.mjs
source_git show "$head:scripts/openai-platform-api-key.mjs" > "$tool"
chmod 0644 "$tool"
chgrp www-data "$tmp"
chmod 0710 "$tmp"
cd "$tmp"
changed=0
armed=0
phase=prepare
site_write(){
  local target
  target=$(mktemp /etc/nginx/.unda.XXXXXXXX)
  cp -p "$1" "$target"
  mv -Tf "$target" "$site"
  nginx -t -q && systemctl reload nginx
}
restore_site(){
  if ((changed)); then
    site_write "$tmp/previous" || return 1
    cmp "$site" "$tmp/previous" || return 1
    changed=0
    echo UNDA_TRANSFER_CLOSED
  fi
}
finish(){
  local rc=$?
  trap - EXIT ERR HUP TERM INT
  set +e
  if ((rc));then echo "UNDA_PROVISION_STOP $phase";fi
  restore_site || { echo "UNDA_RESTORE_NEEDED $tmp/previous"; exit 1; }
  if ((armed));then
    rm -f "$conf"
    systemctl daemon-reload
    systemctl restart "$svc"
    echo UNDA_SERVICE_RESTORED
  fi
  if [[ -n ${relay:-} ]];then kill "$relay" 2>/dev/null || true;fi
  if [[ -f $envfile || ! -e $tmp/transfer/sealed || ! -s $tmp/transfer/sealed ]];then
    if [[ ${prepared:-0} == 1 && ! -e $tmp/posted ]]; then rm -f "$base/.install.pem"; fi
    rm -rf -- "$tmp"
  else
    echo "UNDA_PENDING_RECEIPT $tmp"
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 1' HUP TERM INT
if [[ ! -e $envfile ]];then
  [[ ! -e $base/.install.pem && ! -L $base/.install.pem ]]
  node "$tool" prepare
  prepared=1
  chgrp www-data route public.json
  chmod 0640 route public.json
  url=$(cat route)
  [[ $url =~ ^/setup-[a-f0-9]{32}$ ]]
  install -d -m 0700 -o www-data -g www-data transfer
  cp route public.json transfer/
  chown www-data:www-data transfer/{route,public.json}
  (cd transfer && exec runuser -u www-data -- /usr/local/bin/node "$tool" relay) 9>&- &
  relay=$!
  for i in {1..50};do [[ -S transfer/incoming.sock ]] && break; sleep 0.1;done
  [[ -S transfer/incoming.sock ]]
  cp -p "$site" previous
  cp -p "$site" candidate
  phase=transfer
  sed -i "/^    location \^~ \/assets\//i\    location = $url { access_log off; error_log /dev/null crit; client_max_body_size 800; client_body_buffer_size 1k; proxy_pass_request_headers off; proxy_set_header Content-Length \$http_content_length; proxy_pass http://unix:$tmp/transfer/incoming.sock:; }" candidate
  grep -Fq "location = $url " candidate
  changed=1
  site_write candidate
  sleep 1
  curl -fs --resolve app.unda.pro:443:127.0.0.1 --max-time 8 "https://app.unda.pro$url" | cmp - public.json
  echo "UNDA_READY $url"
  touch posted
  wait "$relay"
  unset relay
  restore_site
  phase=receipt
  [[ -f transfer/sealed && ! -L transfer/sealed && $(stat -c %s transfer/sealed) == 683 ]]
  echo "UNDA_RECEIPT_REQUIRED"
  for i in 1 2 3; do
    read -rt 300 receipt
    [[ $receipt =~ ^[a-f0-9]{24}$ && $(sha256sum transfer/sealed) == "$receipt"* ]] && break
    echo "UNDA_RECEIPT_MISMATCH"
  done
  node "$tool" decrypt --workspace "$base" --target "$envfile" "$receipt" < transfer/sealed
fi
phase=provider
node "$tool" verify
phase=activation
[[ -d $drop ]] || install -d -m 0755 "$drop"
[[ ! -e $conf && ! -L $conf ]]
{
  printf '[Service]\nEnvironmentFile=%s\n' "$envfile"
  for role in BRAND PLANNING CREATIVE CREATIVE_CRITIC POST_PLANNER POST_WRITER POST_REVIEW EXTRACTION_FALLBACK;do
    echo "Environment=OPENAI_${role}_MODEL=gpt-6.3-astra"
  done
  echo 'Environment=SOCIAL_STUDIO_ENABLED=true SOCIAL_CREATIVE_ENABLED=true SOCIAL_F1_ENABLED=true'
} > activation
armed=1
install -m 0644 activation "$conf"
systemctl daemon-reload
systemctl restart "$svc"
ok=0
for i in {1..25};do
  if curl --max-time 5 -fs -H 'Host: app.unda.pro' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/login -o /dev/null;then ok=1;break;fi
  sleep 1
done
[[ $ok == 1 ]]
has_key
cmp "$site" "$release/scripts/auth/accounts.conf"
systemctl is-active --quiet "$svc"
[[ $(systemctl show -p WorkingDirectory --value "$svc") == "$release" ]]
[[ $(curl -s --resolve app.unda.pro:443:127.0.0.1 --max-time 8 -w '%{http_code}' -H 'Origin: https://app.unda.pro' -d 'action=studio.read' https://app.unda.pro/cabinet/brand -o /dev/null) == 401 ]]
armed=0
echo UNDA_GENERATION_ENABLED
