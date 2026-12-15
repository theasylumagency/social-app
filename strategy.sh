#!/usr/bin/env bash
# Deploy cabinet strategy with a single additive migration. Do not change billing or the public sites.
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
base=0ed2ce12c03237d5a8932da608ad42912db9a718
# The live app is the Social checkout plus UNDA-accounting@990fe6822554d155385d8fd45bcf8d338bcf524b.
# Retain the exact verified overlay, including service selection. No accounting
# files or configuration are fetched from an unpinned branch during deploy.
[[ $previous == /srv/unda/releases/990fe6822554 ]]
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
source_git diff --quiet "$base" "$head" -- db ':(exclude)db/migrations/0027_cabinet_strategy.sql' scripts/flitt src/lib/billing src/app/sandbox src/app/payment package.json package-lock.json scripts/auth/unda-accounts.service
cmp "$previous/scripts/auth/accounts.conf" "$site"
systemctl is-active --quiet unda-bank-v2.socket
sed "s|RELEASE|$previous|g" scripts/auth/unda-accounts.service | cmp - "$unit"
systemctl is-active --quiet "$name"
nginx -t
worker=/etc/systemd/system/unda-strategy.service
timer=/etc/systemd/system/unda-strategy.timer
for f in "$worker" "$timer"; do
  [[ ! -e $f && ! -L $f && $(systemctl show -p LoadState --value "${f##*/}") == not-found ]]
done
echo "UNDA_BUILD ${head:0:12}"
tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
source_git archive "$head" | tar -xf - -C "$tmp"
rm -f "$tmp/.env.example"
include_overlay "$tmp"
chown -R unda:unda "$tmp"
cd "$tmp"
app npm ci --prefer-offline --no-audit --no-fund --loglevel=error
app node --import tsx --test tests/accounting.test.mts tests/cabinet-connections.test.mts tests/brand-overview.test.mts tests/cabinet-portrait.test.mts tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts
app npm run build
app mkdir -p .next/cache
verify_overlay "$tmp"
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
cd "$repo"
mv -T "$tmp" "$release"
backup=$(mktemp -d /var/backups/unda-strategy.XXXXXXXX)
cp -a "$unit" "$backup/unit"
cp -a "$site" "$backup/site"
echo "CHECKPOINT $backup"
sql(){ app psql -X -qAt -v ON_ERROR_STOP=1 -d unda "$@"; }
app pg_dump -Fc -d unda > "$backup/unda.dump"
pg_restore -l "$backup/unda.dump" > "$backup/manifest"
grep -q 'TABLE .*brand_profiles ' "$backup/manifest"
grep -q 'TABLE .*auth_user ' "$backup/manifest"
sql -c "SELECT name FROM schema_migrations ORDER BY name" > "$backup/applied"
find "$release/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort > "$backup/expected"
if ! cmp -s "$backup/applied" "$backup/expected"; then
  grep -v '^0027_cabinet_strategy.sql$' "$backup/expected" | cmp - "$backup/applied"
  sql --single-transaction -c "SET LOCAL lock_timeout='5s'" -f "$release/db/migrations/0027_cabinet_strategy.sql" \
    -c "INSERT INTO schema_migrations(name) VALUES ('0027_cabinet_strategy.sql')"
fi
sql -c "SELECT name FROM schema_migrations ORDER BY name" | cmp - "$backup/expected"
sql -c "SELECT kind,frame,account_set FROM cabinet_strategy_events LIMIT 0"
echo UNDA_STRATEGY_SCHEMA_OK
sed "s|RELEASE|$release|g" scripts/auth/unda-accounts.service > "$backup/next-unit"
sed "s|RELEASE|$release|g" "$release/scripts/auth/unda-strategy.service" > "$backup/next-review"
installing=0
rollback(){
  rc=$?
  if ((rc));then
    set +e
    echo "RESTORING $previous"
    if ((installing));then
      systemctl disable --now unda-strategy.timer
      systemctl stop unda-strategy.service
      rm -f "$worker" "$timer"
    fi
    cp -a "$backup/unit" "$unit"
    cp -a "$backup/site" "$site"
    systemctl daemon-reload
    systemctl restart "$name"
    nginx -t && systemctl reload nginx
  fi
  exit "$rc"
}
trap rollback EXIT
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
installing=1
install -m 0644 "$backup/next-review" "$worker"
install -m 0644 "$release/scripts/auth/unda-strategy.timer" "$timer"
systemctl daemon-reload
systemctl start unda-strategy.service
systemctl enable --now unda-strategy.timer
systemctl is-active --quiet unda-strategy.timer
systemctl is-active --quiet "$name"
echo "UNDA_STRATEGY_OK ${head:0:12}"
