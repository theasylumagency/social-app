#!/usr/bin/env bash
# Deploy the cabinet portrait with a single additive migration. Do not change billing or the public sites.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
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
base=$(source_git rev-parse --verify "${previous##*/}^{commit}")
head=$(source_git rev-parse --verify HEAD)
release=/srv/unda/releases/${head:0:12}
[[ "$previous" != "$release" && ! -e "$release" && -f $unit && ! -L $unit && -f $site && ! -L $site ]]
source_git merge-base --is-ancestor "$base" "$head"
source_git diff --quiet HEAD --
source_git diff --quiet "$base" "$head" -- db ':(exclude)db/migrations/0024_brand_portrait.sql' scripts/flitt src/lib/billing src/app/sandbox src/app/payment package.json package-lock.json scripts/auth/unda-accounts.service
cmp scripts/auth/accounts.conf "$site"
sed "s|RELEASE|$previous|g" scripts/auth/unda-accounts.service | cmp - "$unit"
systemctl is-active --quiet "$name"
nginx -t
echo "UNDA_BUILD ${head:0:12}"
tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
chown unda:unda "$tmp"
source_git archive "$head" | app tar -xf - -C "$tmp"
cd "$tmp"
app npm ci --prefer-offline --no-audit --no-fund --loglevel=error
app node --import tsx --test tests/cabinet-connections.test.mts tests/brand-overview.test.mts tests/cabinet-portrait.test.mts
app npm run build
app mkdir -p .next/cache
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
cd "$repo"
mv -T "$tmp" "$release"
backup=$(mktemp -d /var/backups/unda-portrait.XXXXXXXX)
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
  grep -v '^0024_brand_portrait.sql$' "$backup/expected" | cmp - "$backup/applied"
  sql --single-transaction -c "SET LOCAL lock_timeout='5s'" -f "$release/db/migrations/0024_brand_portrait.sql" \
    -c "INSERT INTO schema_migrations(name) VALUES ('0024_brand_portrait.sql')"
fi
sql -c "SELECT name FROM schema_migrations ORDER BY name" | cmp - "$backup/expected"
sql -c "SELECT kind FROM brand_portrait_events LIMIT 0; SELECT state FROM brand_portrait_sites LIMIT 0"
echo UNDA_PORTRAIT_SCHEMA_OK
sed "s|RELEASE|$release|g" scripts/auth/unda-accounts.service > "$backup/next-unit"
rollback(){
  rc=$?
  if ((rc));then
    set +e
    echo "RESTORING $previous"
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
echo "UNDA_PORTRAIT_OK ${head:0:12}"
