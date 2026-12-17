#!/usr/bin/env bash
# Deploy the GA4 stream picker to app.unda.pro. Only the two systemd units switch releases.
# Use the existing webplan schema and keep both the Nginx sites and credentials intact.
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
base=c3047d8a1d18d107a169290c4377c3a30d45dcf7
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
source_git merge-base --is-ancestor "$base" "$head"
source_git diff --quiet HEAD --
source_git diff --quiet "$base" "$head" -- db scripts/auth scripts/flitt scripts/accounting src/lib/billing \
  src/app/sandbox src/app/payment src/lib/accounting src/app/accounting package.json package-lock.json
config=/etc/unda-accounts.env
[[ -f $config && ! -L $config && $(stat -c '%a:%U' "$config") == 600:root ]]
for key in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET BETTER_AUTH_SECRET BETTER_AUTH_URL;do
  grep -q "^$key=." "$config" || { echo "Missing $key" >&2; exit 1; }
done
worker=/etc/systemd/system/unda-strategy.service
timer=/etc/systemd/system/unda-strategy.timer
[[ -f $worker && ! -L $worker && -f $timer && ! -L $timer ]]
check_services(){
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
echo "UNDA_BUILD $head"
tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
source_git archive "$head" | tar -xf - -C "$tmp"
rm -f "$tmp/.env.example"
include_overlay "$tmp"
chown -R unda:unda "$tmp"
cd "$tmp"
app npm ci --prefer-offline --no-audit --no-fund --loglevel=error
# Only deterministic tests here. The database integration suite runs in isolation before shipping.
app env -u DATABASE_URL node --import tsx --test \
  tests/ga-tags.test.mts tests/ga-matches.test.mts tests/ga-picker.test.mts \
  tests/ga-client.test.mts tests/ga-report.test.mts tests/site-requests.test.mts \
  tests/accounting.test.mts tests/brand-overview.test.mts tests/cabinet-site-benefit.test.mts \
  tests/cabinet-connections.test.mts tests/cabinet-portrait.test.mts \
  tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts \
  tests/cabinet-week.test.mts tests/cabinet-week-ui.test.mts \
  tests/cabinet-discussion.test.mts tests/cabinet-discussion-ui.test.mts
echo UNDA_GATAG_TESTS_OK
app npm run build
app mkdir -p .next/cache
verify_overlay "$tmp"
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
cd "$repo"
check_services
backup=$(mktemp -d /var/backups/unda-gatag.XXXXXXXX)
cp -a "$unit" "$backup/unit"
cp -a "$worker" "$backup/review"
echo "CHECKPOINT $backup"
find "$tmp/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort > "$backup/expected"
[[ $(wc -l < "$backup/expected") == 32 ]]
diff -qr --no-dereference "$previous/db/migrations" "$tmp/db/migrations"
# Check the ledger and required columns without reading any customer rows.
app psql -X -qAt -v ON_ERROR_STOP=1 -d unda > "$backup/applied" <<'SQL'
BEGIN READ ONLY;
SET LOCAL lock_timeout='5s';
SELECT name FROM schema_migrations ORDER BY name COLLATE "C";
SELECT owner_id,week_start,accepted FROM cabinet_week_versions LIMIT 0;
SELECT brand_id,version,period,request_id FROM cabinet_discussions LIMIT 0;
SELECT website,site_state FROM brand_profiles LIMIT 0;
SELECT workspace_id,owner_id,brand_id,status FROM cabinet_site_requests LIMIT 0;
SELECT brand_id,owner_id,host,link,property,stream,name,token_box FROM ga_connections LIMIT 0;
SELECT brand_id,owner_id,host,state_hash,session_hash,phase,version,choices,cursor_key,expires_at FROM ga_intents LIMIT 0;
COMMIT;
SQL
cmp "$backup/applied" "$backup/expected"
echo UNDA_GATAG_SCHEMA_OK
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-accounts.service" > "$backup/next-unit"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-strategy.service" > "$backup/next-review"
check_services
mv -T "$tmp" "$release"
rollback(){
  rc=$?
  trap - EXIT ERR
  if ((rc));then
    set +e
    echo "RESTORING $previous"
    cp -a "$backup/review" "$worker"
    cp -a "$backup/unit" "$unit"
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
echo "UNDA_GATAG_OK ${head:0:12}"
