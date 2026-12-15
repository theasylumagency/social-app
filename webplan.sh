#!/usr/bin/env bash
# Deploy the cabinet and static website together from one reviewed checkout.
# No credentials, checkout behavior, payment units or publishing flags are changed.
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
base=3a76bca007ba65bac3e61108a511c5e6cf193777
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
[[ "$previous" != "$release" && ! -e "$release" && -f $unit && ! -L $unit && -f $site && ! -L $site ]]
source_git merge-base --is-ancestor "$base" "$head"
source_git diff --quiet HEAD --
migrations=(0030_site_state.sql 0031_site_requests.sql 0032_ga_connections.sql)
source_git diff --quiet "$base" "$head" -- db scripts/flitt src/lib/billing src/app/sandbox src/app/payment \
  package.json package-lock.json scripts/auth/unda-accounts.service \
  ':(exclude)db/migrations/0030_site_state.sql' ':(exclude)db/migrations/0031_site_requests.sql' \
  ':(exclude)db/migrations/0032_ga_connections.sql' ':(exclude)src/lib/billing/workspace.ts' \
  ':(exclude)src/app/sandbox/page.tsx'
config=/etc/unda-accounts.env
[[ -f $config && ! -L $config && $(stat -c '%a:%U' "$config") == 600:root ]]
for key in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET BETTER_AUTH_SECRET BETTER_AUTH_URL;do
  grep -q "^$key=." "$config" || { echo "Missing $key" >&2; exit 1; }
done

# Only a root previously selected by the managed public vhost may be used.
pub=/etc/nginx/sites-enabled/unda-public
[[ -f "$pub" && ! -L "$pub" ]]
grep -Fxq '# UNDA public pages. Managed release 993b1c6.' "$pub"
old_public=$(sed -nE 's|^    root (/var/www/unda-public/cabinet-[a-f0-9]{12});$|\1|p' "$pub")
[[ $old_public =~ ^/var/www/unda-public/cabinet-[a-f0-9]{12}$ ]]
public_root=/var/www/unda-public/cabinet-${head:0:12}
[[ -d $old_public && ! -L $old_public && ! -e $public_root && ! -L $public_root ]]
[[ -z $(find "$old_public" ! -type f ! -type d -print -quit) ]]
pub_digest=$(sha256sum "$pub")
cmp "$previous/scripts/auth/accounts.conf" "$site"
systemctl is-active --quiet unda-bank-v2.socket
sed "s|RELEASE|$previous|g" scripts/auth/unda-accounts.service | cmp - "$unit"
systemctl is-active --quiet "$name"
nginx -t
worker=/etc/systemd/system/unda-strategy.service
timer=/etc/systemd/system/unda-strategy.timer
cmp scripts/auth/unda-strategy.timer "$timer"
sed "s|RELEASE|$previous|g" scripts/auth/unda-strategy.service | cmp - "$worker"
systemctl is-active --quiet unda-strategy.timer
! systemctl is-active --quiet unda-strategy.service || exit 1
echo "UNDA_BUILD ${head:0:12}"
tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
source_git archive "$head" | tar -xf - -C "$tmp"
rm -f "$tmp/.env.example"
include_overlay "$tmp"
chown -R unda:unda "$tmp"
cd "$tmp"
app npm ci --prefer-offline --no-audit --no-fund --loglevel=error
app env UNDA_PUBLIC_FIXTURE="$old_public" node --test tests/public-offer.test.mjs
app node --import tsx --test tests/site-requests.test.mts tests/cabinet-site-benefit.test.mts tests/ga-client.test.mts tests/ga-report.test.mts
app node --import tsx --test tests/accounting.test.mts tests/cabinet-connections.test.mts tests/brand-overview.test.mts tests/cabinet-portrait.test.mts tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts tests/cabinet-week.test.mts tests/cabinet-week-ui.test.mts tests/cabinet-discussion.test.mts tests/cabinet-discussion-ui.test.mts
app npm run build
app mkdir -p .next/cache
verify_overlay "$tmp"
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
# The transform checks the input hashes on a private copy, never on live files.
stage=$(mktemp -d /var/www/unda-public/.webplan.XXXXXXXX)
cp -a "$old_public/." "$stage/"
chown -R unda:unda "$stage"
app node scripts/public/offer.mjs "$stage"
chown -R root:root "$stage"
chmod -R a+rX,go-w "$stage"
grep -Fq 'class="website-note"' "$stage/index.html"
grep -Fq 'id="website"' "$stage/social/index.html"
test -s "$stage/assets/offer.css"
for file in terms/index.html refunds/index.html assets/main.css assets/main.js;do
  cmp -s "$stage/$file" "$old_public/$file"
done
for migration in "${migrations[@]}";do test -s "db/migrations/$migration";done
cd "$repo"
[[ $(sha256sum "$pub") == "$pub_digest" ]]
[[ $(systemctl show -p WorkingDirectory --value "$name") == "$previous" ]]
backup=$(mktemp -d /var/backups/unda-webplan.XXXXXXXX)
cp -a "$pub" "$backup/public"
sed "s|^    root $old_public;\$|    root $public_root;|" "$backup/public" > "$backup/next-public"
grep -Fxq "    root $public_root;" "$backup/next-public"
cp -a "$unit" "$backup/unit"
cp -a "$worker" "$backup/review"
cp -a "$site" "$backup/site"
echo "CHECKPOINT $backup"
sql(){ app psql -X -qAt -v ON_ERROR_STOP=1 -d unda "$@"; }
app pg_dump -Fc -d unda > "$backup/unda.dump"
pg_restore -l "$backup/unda.dump" > "$backup/manifest"
grep -q 'TABLE .*brand_profiles ' "$backup/manifest"
grep -q 'TABLE .*auth_user ' "$backup/manifest"
sql -c "SELECT name FROM schema_migrations ORDER BY name" > "$backup/applied"
find "$tmp/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort > "$backup/expected"
find "$previous/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort > "$backup/base"
{ cat "$backup/base"; printf '%s\n' "${migrations[@]}"; } | cmp - "$backup/expected"
if ! cmp -s "$backup/applied" "$backup/expected"; then
  cmp "$backup/applied" "$backup/base"
  # A partial or unexpected schema must not be advanced. Keep the migration
  # ledger and all three additions atomic and refuse a concurrent ledger change.
  args=(--single-transaction -c "SET LOCAL lock_timeout='5s'" -c 'LOCK TABLE schema_migrations IN EXCLUSIVE MODE')
  expected_digest=$(sha256sum < "$backup/base" | cut -d' ' -f1)
  args+=(-c "DO \$\$ BEGIN
    IF (SELECT encode(sha256(convert_to(string_agg(name || chr(10), '' ORDER BY name COLLATE \"C\"),'UTF8')), 'hex') FROM schema_migrations)
        IS DISTINCT FROM '$expected_digest' THEN
      RAISE EXCEPTION 'Migration list changed during preflight';
    END IF;
  END \$\$")
  for migration in "${migrations[@]}";do
    args+=(-f "$tmp/db/migrations/$migration" -c "INSERT INTO schema_migrations(name) VALUES ('$migration')")
  done
  sql "${args[@]}"
fi
sql -c "SELECT name FROM schema_migrations ORDER BY name" | cmp - "$backup/expected"
sql -c "SELECT owner_id,week_start,accepted FROM cabinet_week_versions LIMIT 0"
sql -c "SELECT brand_id,version,period,request_id FROM cabinet_discussions LIMIT 0"
sql -c "SELECT site_state FROM brand_profiles LIMIT 0"
sql -c "SELECT workspace_id,owner_id,brand_id,status FROM cabinet_site_requests LIMIT 0"
sql -c "SELECT brand_id,owner_id,host FROM ga_connections LIMIT 0"
echo UNDA_WEBPLAN_SCHEMA_OK
mv -T "$tmp" "$release"
mv -T "$stage" "$public_root"
sed "s|RELEASE|$release|g" scripts/auth/unda-accounts.service > "$backup/next-unit"
sed "s|RELEASE|$release|g" "$release/scripts/auth/unda-strategy.service" > "$backup/next-review"
public_installed=0
rollback(){
  rc=$?
  trap - EXIT ERR
  if ((rc));then
    set +e
    echo "RESTORING $previous"
    cp -a "$backup/review" "$worker"
    cp -a "$backup/unit" "$unit"
    if ((public_installed));then cp -a "$backup/public" "$pub";fi
    systemctl daemon-reload
    systemctl restart "$name"
    if ((public_installed));then nginx -t && systemctl reload nginx;fi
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
install -m 0644 "$backup/next-review" "$worker"
systemctl daemon-reload
[[ $(systemctl show -p WorkingDirectory --value unda-strategy.service) == "$release" ]]
systemctl is-active --quiet unda-strategy.timer
systemctl is-active --quiet "$name"
# Change the public root only once the app and both of its systemd units pass.
[[ $(sha256sum "$pub") == "$pub_digest" ]]
public_installed=1
install -m 0644 "$backup/next-public" "$pub"
nginx -t
systemctl reload nginx
public_check(){
  local route=$1 file=$2 attempt
  for attempt in {1..6};do
    if curl --resolve unda.pro:443:127.0.0.1 -fsS --max-time 7 "https://unda.pro/$route" -o "$backup/probe" &&
        cmp -s "$backup/probe" "$public_root/$file";then return 0;fi
    sleep 1
  done
  echo "Public HTTPS mismatch /$route" >&2
  return 1
}
public_check '' index.html
public_check social social/index.html
public_check social/ social/index.html
for page in terms privacy refunds;do public_check "$page" "$page/index.html";done
for asset in offer.css main.css main.js;do public_check "assets/$asset" "assets/$asset";done
cmp -s "$backup/site" "$site"
[[ $(https -w '%{http_code}' https://app.unda.pro/login) == 200 ]]
systemctl is-active --quiet "$name"
echo "UNDA_PUBLIC_HTTPS_OK ${head:0:12}"
echo "UNDA_WEBPLAN_OK ${head:0:12}"
