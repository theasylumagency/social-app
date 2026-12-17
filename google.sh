#!/usr/bin/env bash
# Deploy the reviewed section 9 notice to both Next and the public website.
# One commit on top of google-review, adding only this script. No DB, OAuth or payment changes.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
trap 'echo "UNDA_STOP line $LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
cd "$(dirname "$0")"
repo=$PWD
source_git(){ sudo -Hu "$SUDO_USER" git -C "$repo" "$@"; }
app(){ sudo -Hu unda env PATH="$PATH" NEXT_TELEMETRY_DISABLED=1 "$@"; }
exec 9>/run/lock/unda-public.lock
flock -n 9
name=unda-accounts
unit=/etc/systemd/system/$name.service
site=/etc/nginx/sites-enabled/unda-sandbox
previous=$(systemctl show -p WorkingDirectory --value "$name")
[[ $previous =~ ^/srv/unda/releases/([a-f0-9]{12})$ ]]
base=de1f5ab69f16a977db1485680eb4a085d3de579e
reviewed=3b7fdd77039f8b9844e6a207f3b1f14ab5be9297
# The live app is the Social checkout plus UNDA-accounting@990fe6822554d155385d8fd45bcf8d338bcf524b.
# Retain the exact verified overlay, including service selection. No accounting
# files or configuration are fetched from an unpinned branch during deploy.
[[ $previous == /srv/unda/releases/${base:0:12} ]]
overlay=(src/app/accounting src/lib/accounting scripts/accounting
  db/migrations/0025_accounting.sql db/migrations/0026_ledger_accounts.sql
  scripts/auth/accounts.conf src/app/cabinet/frame.tsx src/app/cabinet/palette.css src/app/page.tsx
  tests/accounting-db.test.mts tests/accounting.test.mts)
verify_overlay(){
  local digest
  digest=$(cd "$1" && find "${overlay[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum)
  [[ ${digest%% *} == bcfbace5325005002dc5d2d3d849355d65d9d5fe6adb544662343954af86d308 ]]
}
include_overlay(){
  tar -C "$previous" -cf - "${overlay[@]}" | tar -xf - -C "$1"
  verify_overlay "$1"
}
verify_overlay "$previous"
# Compare deployed sources as well as Git refs. A production release can
# contain changes from a separate deployment. Do not overwrite those.
check_base(){
  local dir rc=0
  dir=$(mktemp -d)
  source_git archive "$base" | tar -xf - -C "$dir"
  include_overlay "$dir"
  rm -f "$dir/.env.example"
  (cd "$dir" && diff -qr --no-dereference -x .next -x node_modules -x next-env.d.ts -x tsconfig.tsbuildinfo . "$previous") || rc=$?
  rm -rf -- "$dir"
  return "$rc"
}
echo "CHECK_SOURCES $previous"
check_base
head=$(source_git rev-parse --verify HEAD)
release=/srv/unda/releases/${head:0:12}
[[ "$previous" != "$release" && ! -e "$release" && ! -L "$release" && -f $unit && ! -L $unit && -f $site && ! -L $site ]]
[[ $(source_git rev-parse "$head^") == "$reviewed" ]]
[[ $(source_git rev-parse "$reviewed^") == "$base" ]]
[[ $(source_git diff --name-only "$reviewed" "$head") == google.sh ]]
source_git diff --quiet HEAD --
source_git show "$head:google.sh" | cmp - "$repo/google.sh"
[[ $(sha256sum < "$previous/scripts/public/policies.mjs" | cut -d' ' -f1) == 5b7fc8270f1bd9e4325d21d5c587b2574b8d1d7f334a2682891587edc872590b ]]
pub=/etc/nginx/sites-enabled/unda-public
old_public=/var/www/unda-public/cabinet-c3047d8a1d18
public_root=/var/www/unda-public/cabinet-${head:0:12}
privacy=$old_public/privacy/index.html
[[ -f $pub && ! -L $pub && -d $old_public && ! -L $old_public && ! -e $public_root && ! -L $public_root ]]
grep -Fxq '# UNDA public pages. Managed release 993b1c6.' "$pub"
[[ $(sed -nE 's|^    root (/var/www/unda-public/cabinet-[a-f0-9]{12});$|\1|p' "$pub") == "$old_public" ]]
[[ -z $(find "$old_public" ! -type f ! -type d -print -quit) ]]
[[ -f $privacy && ! -e $privacy.gz && ! -e $privacy.br ]]
pub_digest=$(sha256sum "$pub")
old_digest=$(sha256sum "$privacy")
worker=/etc/systemd/system/unda-strategy.service
timer=/etc/systemd/system/unda-strategy.timer
[[ -f $worker && ! -L $worker && -f $timer && ! -L $timer ]]
check_services(){
  [[ $(sha256sum "$pub") == "$pub_digest" && $(sha256sum "$privacy") == "$old_digest" ]]
  [[ $(systemctl show -p WorkingDirectory --value "$name") == "$previous" ]]
  cmp "$previous/scripts/auth/accounts.conf" "$site"
  cmp "$previous/scripts/auth/unda-strategy.timer" "$timer"
  sed "s|RELEASE|$previous|g" "$previous/scripts/auth/unda-accounts.service" | cmp - "$unit"
  sed "s|RELEASE|$previous|g" "$previous/scripts/auth/unda-strategy.service" | cmp - "$worker"
  systemctl is-active --quiet unda-bank-v2.socket
  systemctl is-active --quiet "$name"
  systemctl is-active --quiet unda-strategy.timer
  [[ $(systemctl show -p ActiveState --value unda-strategy.service) == inactive ]]
}
check_services
nginx -t
backup=$(mktemp -d /var/backups/unda-google.XXXXXXXX)
echo "CHECKPOINT $backup"
cp -a "$pub" "$backup/public"
cp -a "$unit" "$backup/unit"
cp -a "$worker" "$backup/review"
cp -a "$privacy" "$backup/original.html"
sha256sum "$privacy"
get(){
  local host=$1 route=$2 out=$3
  curl -fsS --max-time 8 --resolve "$host:443:127.0.0.1" "https://$host/$route" -o "$out" -w '%{http_code}' | grep -qx 200
}
get unda.pro privacy "$backup/before-public"
cmp "$backup/before-public" "$privacy"
get app.unda.pro privacy "$backup/before-app"
grep -Fq 'განახლებულია 2026 წლის 15 დეკემბერს.' "$backup/before-app"
grep -Fq 'id="part-9"' "$backup/before-app"

echo "UNDA_BUILD $head"
tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
source_git archive "$head" | tar -xf - -C "$tmp"
rm -f "$tmp/.env.example"
include_overlay "$tmp"
chown -R unda:unda "$tmp"
cd "$tmp"
app npm ci --prefer-offline --no-audit --no-fund --loglevel=error
printf '%s  %s\n' \
  c6f46c8030a665729c55f39874d41fa01f3cde5f18d3952b7cb865ac6fd86377 scripts/public/policies.mjs \
  5e56756d49f37e17848292d021fb802e4544f9e322609ce52f7dd17788a7307c scripts/public/google-privacy.mjs \
  5d34118f3078edd767339c77317ad713265408052768ef45225e6dc897928701 tests/google-privacy.test.mjs | sha256sum --check -
app env UNDA_WEBPLAN_PRIVACY="$privacy" node --test tests/google-privacy.test.mjs
app node scripts/public/google-privacy.mjs "$privacy" "$tmp/new-privacy.html"
[[ -f new-privacy.html && ! -L new-privacy.html ]]
cp new-privacy.html "$backup/updated.html"
rm new-privacy.html
# Clone the entire static site, retaining original ownership and modes.
stage=$(mktemp -d /var/www/unda-public/.google.XXXXXXXX)
cp -a "$old_public/." "$stage/"
chmod --reference="$old_public" "$stage"
diff -qr --no-dereference "$old_public" "$stage"
static_manifest(){
  (cd "$1" && find . -type f ! -path './privacy/index.html' -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
static_manifest "$old_public" > "$backup/other-files"
check_static(){
  cmp "$backup/updated.html" "$stage/privacy/index.html"
  static_manifest "$old_public" | cmp - "$backup/other-files"
  static_manifest "$stage" | cmp - "$backup/other-files"
}
install -m 0644 "$backup/updated.html" "$stage/privacy/index.html"
check_static
# Only deterministic tests here. The database integration suite runs in isolation before shipping.
app env -u DATABASE_URL node --import tsx --test \
  tests/ga-tags.test.mts tests/ga-matches.test.mts tests/ga-picker.test.mts \
  tests/ga-client.test.mts tests/ga-report.test.mts tests/site-requests.test.mts \
  tests/accounting.test.mts tests/brand-overview.test.mts tests/cabinet-site-benefit.test.mts \
  tests/cabinet-connections.test.mts tests/cabinet-portrait.test.mts \
  tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts \
  tests/cabinet-week.test.mts tests/cabinet-week-ui.test.mts \
  tests/cabinet-discussion.test.mts tests/cabinet-discussion-ui.test.mts
echo UNDA_GOOGLE_TESTS_OK
app npm run build
app mkdir -p .next/cache
verify_overlay "$tmp"
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
cd "$repo"
check_services
diff -qr --no-dereference "$previous/db/migrations" "$tmp/db/migrations"
sed "s|^    root $old_public;\$|    root $public_root;|" "$backup/public" > "$backup/next-public"
grep -Fxq "    root $public_root;" "$backup/next-public"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-accounts.service" > "$backup/next-unit"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-strategy.service" > "$backup/next-review"
check_static
check_services
mv -T "$tmp" "$release"
mv -T "$stage" "$public_root"
public_installed=0
rollback(){
  rc=$?
  trap - EXIT ERR
  if ((rc));then
    set +e
    echo "RESTORING $previous"
    cp -a "$backup/review" "$worker"
    cp -a "$backup/unit" "$unit"
    if ((public_installed)); then cp -a "$backup/public" "$pub"; nginx -t && systemctl reload nginx; fi
    systemctl daemon-reload
    systemctl restart "$name"
  fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
install -m 0644 "$backup/next-unit" "$unit"
systemctl daemon-reload
systemctl restart "$name"
login(){
  curl --max-time 6 -fs -H 'Host: app.unda.pro' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/login -o "$backup/probe" && grep -Fq 'Google-ით გაგრძელება' "$backup/probe"
}
for i in {1..15};do login && break; sleep 1;done
login
https(){ curl --resolve app.unda.pro:443:127.0.0.1 --max-time 7 -sS -o /dev/null "$@"; }
for i in {1..6};do
  code=$(https -w '%{http_code}' -X POST -H 'Origin: https://app.unda.pro' https://app.unda.pro/cabinet/metrics)
  [[ "$code" == 401 ]] && break
  sleep 1
done
[[ $code == 401 ]]
[[ $(https -w '%{redirect_url}' https://app.unda.pro/cabinet) == https://app.unda.pro/login\?next=* ]]
[[ $(https -w '%{http_code}' https://app.unda.pro/login) == 200 ]]
systemctl is-active --quiet "$name"
[[ $(https -w '%{http_code}' -X POST -H 'Origin: https://app.unda.pro' https://app.unda.pro/cabinet/brand) == 401 ]]
[[ $(https -w '%{http_code}' https://app.unda.pro/research) == 200 ]]
[[ $(https -w '%{http_code}' https://app.unda.pro/accounting) == 307 ]]
[[ $(https -w '%{http_code}' -H 'Origin: https://app.unda.pro' -H 'X-UNDA: accounting' -H 'Content-Type: application/json' -d '{"op":"view"}' https://app.unda.pro/accounting/action) == 401 ]]
systemctl is-active --quiet unda-bank-v2.socket
echo UNDA_ACCOUNTING_ROUTES_OK
[[ $(systemctl show -p ActiveState --value unda-strategy.service) == inactive ]]
install -m 0644 "$backup/next-review" "$worker"
systemctl daemon-reload
[[ $(systemctl show -p WorkingDirectory --value unda-strategy.service) == "$release" ]]
systemctl is-active --quiet unda-strategy.timer
systemctl is-active --quiet "$name"
[[ $(systemctl show -p WorkingDirectory --value "$name") == "$release" ]]
cmp "$release/scripts/auth/accounts.conf" "$site"
get app.unda.pro privacy "$backup/after-app"
grep -Fq 'id="part-9"' "$backup/after-app"
grep -Fq 'ტეგის შემოწმებას' "$backup/after-app"
grep -Fq 'განახლებულია 2026 წლის 17 დეკემბერს.' "$backup/after-app"
grep -Fq 'https://myaccount.google.com/connections' "$backup/after-app"
echo UNDA_GOOGLE_APP_OK
[[ $(sha256sum "$pub") == "$pub_digest" && $(sha256sum "$privacy") == "$old_digest" ]]
public_installed=1
install -m 0644 "$backup/next-public" "$pub"
nginx -t
systemctl reload nginx
for attempt in {1..8}; do
  if get unda.pro privacy "$backup/after-public" && cmp -s "$backup/after-public" "$backup/updated.html"; then break; fi
  sleep 1
done
get unda.pro privacy "$backup/after-public"
cmp "$backup/after-public" "$backup/updated.html"
for page in index social terms refunds; do
  route=$page
  file=$page/index.html
  if [[ $page == index ]]; then route=""; file=index.html; fi
  get unda.pro "$route" "$backup/probe"
  cmp "$backup/probe" "$old_public/$file"
done
get app.unda.pro privacy "$backup/probe"
grep -Fq 'ტეგის შემოწმებას' "$backup/probe"
get app.unda.pro login "$backup/probe"
grep -Fq 'Google-ით გაგრძელება' "$backup/probe"
systemctl is-active --quiet "$name"
systemctl is-active --quiet unda-strategy.timer
systemctl is-active --quiet unda-bank-v2.socket
sha256sum "$public_root/privacy/index.html"
echo "UNDA_GOOGLE_OK ${head:0:12}"
