#!/usr/bin/env bash
# sudo bash demo.sh [G-XXXXXXXXXX] from /home/ubuntu/a on gdemo.
# Only issue TLS after DNS has been approved. Without a tag, publish the untracked page.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/snap/bin LC_ALL=C
umask 022
trap 'echo "DEMO_STOP line $LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
[[ $# == 0 || ( $# == 1 && ${1:-} =~ ^G-[A-Z0-9]{10}$ ) ]]
host=demo.unda.pro
ip=135.125.236.154
repo=/home/ubuntu/a
base=f71ca8cea7ffba425b128d43865c77abeee974c2
site=/etc/nginx/sites-enabled/zz-unda-demo
marker='# UNDA Analytics demo. Managed by demo.sh.'
live=/etc/letsencrypt/live/$host
acme=/var/www/unda-acme
ca=https://acme-v02.api.letsencrypt.org/directory
exec 9>/run/lock/unda-public.lock
flock -n 9
[[ $0 -ef "$repo/demo.sh" && ! -L "$repo/demo.sh" ]]
git_src(){ sudo -Hu ubuntu git -C "$repo" "$@"; }
head=$(git_src rev-parse HEAD)
[[ $(git_src branch --show-current) == gdemo ]]
[[ $(git_src rev-list -1 --parents HEAD) == "$head $base" ]]
[[ $(git_src diff --no-renames --name-status "$base" "$head") == $'A\tdemo.sh\nA\tscripts/demo/index.html\nA\tscripts/demo/render.mjs\nA\ttests/demo.test.mjs' ]]
git_src diff --quiet HEAD --
git_src show "$head:demo.sh" | cmp - "$repo/demo.sh"
echo "DEMO_CHECK $head"
ip -o -4 addr show scope global | awk -v ip="$ip" 'split($4,a,"/") && a[1]==ip {ok=1} END{exit !ok}'
python3 - "$host" "$ip" <<'PY'
import socket,sys
answers={x[4][0] for x in socket.getaddrinfo(sys.argv[1],443,type=socket.SOCK_STREAM)}
if answers != {sys.argv[2]}: sys.exit("DEMO_DNS_MISMATCH")
PY
systemctl is-active --quiet nginx
[[ -d $acme && ! -L $acme && ! -L $site ]]
command -v certbot > /dev/null
account=$(sed -nE 's/^account[[:space:]]*=[[:space:]]*([a-f0-9]{32})[[:space:]]*$/\1/p' /etc/letsencrypt/renewal/app.unda.pro.conf)
[[ $account =~ ^[a-f0-9]{32}$ ]]
acct=/etc/letsencrypt/accounts/${ca#https://}/$account
[[ -s $acct/regr.json && -s $acct/private_key.json ]]
# Reject any prior vhost reference outside our own file, including duplicate names.
nginx -T | awk -v own="$site:" -v host="$host" '
  /^# configuration file / {skip=($4==own)}
  !skip && index(tolower($0),host) {bad=1}
  END{exit bad}'
probe(){ curl -fsS --max-time 10 --resolve "$1:443:127.0.0.1" "https://$1/$2" -o /dev/null -w '%{http_code}' | grep -qx 200; }
other_sites(){ probe unda.pro '' && probe app.unda.pro login; }
other_sites

# Build only the three reviewed inputs. Neither tests nor renderer run as root.
tmp=$(mktemp -d /var/tmp/unda-demo.XXXXXXXX)
chmod 0711 "$tmp"
install -d -m 0700 -o ubuntu "$tmp/src"
git_src archive "$head" scripts/demo/index.html scripts/demo/render.mjs tests/demo.test.mjs |
  sudo -Hu ubuntu tar -xf - -C "$tmp/src"
(
  cd "$tmp/src"
  sudo -Hu ubuntu node --test tests/demo.test.mjs
  sudo -Hu ubuntu node scripts/demo/render.mjs "$tmp/src/index.html" "$@"
)
[[ -s $tmp/src/index.html && ! -L $tmp/src/index.html ]]
install -m 0644 "$tmp/src/index.html" "$tmp/index.html"
grep -Fq '<title>UNDA | Analytics demo</title>' "$tmp/index.html"
if (($#)); then
  grep -Fq "gtag('config', '$1'" "$tmp/index.html"
else
  ! grep -Eq 'G-[A-Z0-9]{10}|googletagmanager\.com|gtag\(' "$tmp/index.html" || exit 1
fi
digest=$(sha256sum < "$tmp/index.html" | cut -d' ' -f1)
root=/var/www/unda-demo-$digest
# One dedicated vhost. The initial ACME-only configuration serves no content.
config(){
  cat <<HTTP
$marker
server {
    listen 80;
    listen [::]:80;
    server_name $host;
    access_log off;
    location ^~ /.well-known/acme-challenge/ {
        root $acme;
        default_type text/plain;
        try_files \$uri =404;
    }
HTTP
  if [[ $# == 0 ]]; then
    printf '    location / { return 404; }\n}\n'
    return
  fi
  cat <<HTTPS
    location / { return 308 https://$host\$request_uri; }
}
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name $host;
    ssl_certificate $live/fullchain.pem;
    ssl_certificate_key $live/privkey.pem;
    root $1;
    charset utf-8;
    access_log off;
    error_log /dev/null crit;
    server_tokens off;
    add_header Strict-Transport-Security max-age=86400 always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy same-origin always;
    add_header Content-Security-Policy "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" always;
    add_header X-Robots-Tag "noindex, nofollow" always;
    add_header Cache-Control "no-store" always;
    location = / { default_type text/html; try_files /index.html =404; }
    location / { return 404; }
}
HTTPS
}
prior=0
if [[ -e $site ]]; then
  [[ -f $site && $(head -n1 "$site") == "$marker" && $(stat -c %u "$site") == 0 ]]
  old=$(sed -nE 's|^    root (/var/www/unda-demo-[a-f0-9]{64});$|\1|p' "$site")
  [[ $old =~ ^/var/www/unda-demo-[a-f0-9]{64}$ && -f $old/index.html ]]
  config "$old" | cmp - "$site"
  prior=1
fi
if [[ -e $root || -L $root ]]; then
  [[ -d $root && ! -L $root && ! -L $root/index.html && -f $root/index.html ]]
  [[ $(stat -c %u:%a "$root") == 0:755 && $(stat -c %u:%a "$root/index.html") == 0:644 ]]
  cmp "$tmp/index.html" "$root/index.html"
else
  install -d -m 0755 "$root"
  install -m 0644 "$tmp/index.html" "$root/index.html"
fi
# Backups and staged configs stay outside the enabled sites directory.
checkpoint=$(mktemp -d /etc/nginx/.unda-demo.XXXXXXXX)
echo "DEMO_CHECKPOINT $checkpoint"
if ((prior)); then cp -a "$site" "$checkpoint/original"; fi
changed=0
rollback(){
  rc=$?
  trap - ERR EXIT INT TERM HUP
  if ((rc && changed)); then
    set +e
    echo DEMO_RESTORING
    if ((prior)); then cp -a "$checkpoint/original" "$checkpoint/restore" && mv -T "$checkpoint/restore" "$site"
    else mv -T "$site" "$checkpoint/failed"; fi
    nginx -t && systemctl reload nginx && other_sites && echo DEMO_RESTORED
  fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
use_config(){
  config "$@" > "$checkpoint/next"
  chmod 0644 "$checkpoint/next"
  if [[ -e $site ]]; then
    [[ ! -L $site && $(head -n1 "$site") == "$marker" ]]
    if cmp -s "$checkpoint/next" "$site"; then return; fi
  fi
  mv -T "$checkpoint/next" "$site"
  changed=1
  nginx -t
  systemctl reload nginx
}
if [[ ! -e $live ]]; then
  [[ $prior == 0 && ! -L $live && ! -e /etc/letsencrypt/renewal/$host.conf && ! -e /etc/letsencrypt/archive/$host ]]
  use_config
  certbot certonly --non-interactive --config /dev/null --no-directory-hooks \
    --server "$ca" --account "$account" --cert-name "$host" -d "$host" --webroot -w "$acme" \
    --deploy-hook 'nginx -t && systemctl reload nginx'
fi
[[ -d $live && ! -L $live && -s $live/privkey.pem && -s $live/fullchain.pem ]]
[[ $(openssl x509 -in "$live/fullchain.pem" -noout -ext subjectAltName | tail -n +2 | tr -d '[:space:]') == "DNS:$host" ]]
openssl x509 -in "$live/fullchain.pem" -noout -checkend 86400
use_config "$root"
for attempt in {1..10}; do
  if curl -fsS --max-time 6 --resolve "$host:443:127.0.0.1" "https://$host/" -D "$tmp/headers" -o "$tmp/body" \
    && cmp -s "$tmp/index.html" "$tmp/body" && grep -qi '^x-robots-tag: noindex' "$tmp/headers" \
    && grep -qi '^content-type: text/html; charset=utf-8' "$tmp/headers"; then break; fi
  if ((attempt == 10)); then exit 1; fi
  sleep 1
done
[[ $(curl -sS --max-time 6 --resolve "$host:80:127.0.0.1" "http://$host/" -o /dev/null -w '%{redirect_url}') == "https://$host/" ]]
other_sites
systemctl is-active --quiet nginx
echo "UNDA_DEMO_OK ${head:0:12} ${1:-NO_TAG}"
