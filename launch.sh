#!/usr/bin/env bash
# Run as ubuntu via sudo bash launch.sh from the reviewed UNDA branch.
# Both releases are built beside the active versions. A failed switch restores
# the previous units and web root. The two additive migrations remain in place
# on rollback so no newly saved research or other customer data is discarded.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
phase=preflight
trap 'printf "UNDA_STOP %s line %s\n" "$phase" "$LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
cd "$(dirname "$0")"
repo=$PWD
source_git(){ sudo -Hu "$SUDO_USER" git -C "$repo" "$@"; }
app(){ sudo -Hu unda env PATH="$PATH" NEXT_TELEMETRY_DISABLED=1 "$@"; }
sql(){ app psql -X -qAt -v ON_ERROR_STOP=1 -d unda "$@"; }
exec 9>/run/lock/unda-public.lock
flock -n 9
name=unda-accounts
unit=/etc/systemd/system/$name.service
worker=/etc/systemd/system/unda-strategy.service
timer=/etc/systemd/system/unda-strategy.timer
site=/etc/nginx/sites-enabled/unda-sandbox
pub=/etc/nginx/sites-enabled/unda-public
dropdir=$unit.d
drop=$dropdir/40-study-admin.conf
for item in "$unit" "$worker" "$timer" "$site" "$pub"; do [[ -f $item && ! -L $item ]]; done
[[ ! -L $dropdir && ! -L $drop ]]
base=a576d4151192fe57594633595e3e66af43ea03dc
head=$(source_git rev-parse --verify HEAD)
source_git merge-base --is-ancestor "$base" "$head"
source_git diff --quiet HEAD --
source_git show "$head:launch.sh" | cmp - "$repo/launch.sh"
previous=$(systemctl show -p WorkingDirectory --value "$name")
release=/srv/unda/releases/${head:0:12}
[[ $previous =~ ^/srv/unda/releases/[a-f0-9]{12}$ && ! -L $previous && -d $previous ]]
[[ ! -e $release && ! -L $release ]]
old_public=$(sed -nE 's|^[[:space:]]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[[:space:]]*$|\1|p' "$pub")
public_root=/var/www/unda-public/cabinet-${head:0:12}
[[ $old_public =~ ^/var/www/unda-public/cabinet-[a-f0-9]{12}$ && -d $old_public && ! -L $old_public ]]
[[ ! -e $public_root && ! -L $public_root && -z $(find "$old_public" ! -type f ! -type d -print -quit) ]]
[[ -z $(find "$previous" \( -name node_modules -o -name .next \) -prune -o ! -type f ! -type d -print -quit) ]]
migrations=(0033_free_study.sql 0034_study_metrics.sql)
# The live tree also contains Accounting and its service selector. No release
# from a different repository is fetched. Overlay only reviewed changed files.
overlay=(src/app/accounting src/lib/accounting scripts/accounting
  db/migrations/0025_accounting.sql db/migrations/0026_ledger_accounts.sql
  scripts/auth/accounts.conf src/app/cabinet/frame.tsx src/app/cabinet/palette.css src/app/page.tsx
  tests/accounting-db.test.mts tests/accounting.test.mts)
source_git diff --quiet "$base" "$head" -- "${overlay[@]}" db scripts/flitt scripts/auth \
  src/lib/billing src/app/sandbox src/app/payment package.json package-lock.json \
  ':(exclude)db/migrations/0033_free_study.sql' ':(exclude)db/migrations/0034_study_metrics.sql' \
  ':(exclude)src/lib/billing/workspace.ts' ':(exclude)src/app/sandbox/start/route.ts'
source_git diff --quiet --no-renames --diff-filter=DT "$base" "$head" --
backup=$(mktemp -d /var/backups/unda-launch.XXXXXXXX)
echo "CHECKPOINT $backup"
echo "UNDA_PREFLIGHT $previous -> ${head:0:12}"
cp -a "$unit" "$backup/unit"
cp -a "$worker" "$backup/review"
cp -a "$pub" "$backup/public"
cp -a "$site" "$backup/site"
if [[ -e $drop ]]; then cp -a "$drop" "$backup/admin-original"; fi
static_manifest(){
  (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
overlay_manifest(){
  (cd "$1" && find "${overlay[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
static_manifest "$old_public" > "$backup/static"
overlay_manifest "$previous" > "$backup/accounting"
check_services(){
  [[ $(systemctl show -p WorkingDirectory --value "$name") == "$previous" ]]
  cmp "$backup/public" "$pub"
  cmp "$previous/scripts/auth/accounts.conf" "$site"
  cmp "$previous/scripts/auth/unda-strategy.timer" "$timer"
  sed "s|RELEASE|$previous|g" "$previous/scripts/auth/unda-accounts.service" | cmp - "$unit"
  sed "s|RELEASE|$previous|g" "$previous/scripts/auth/unda-strategy.service" | cmp - "$worker"
  for service in "$name" unda-bank-v2.socket unda-strategy.timer; do systemctl is-active --quiet "$service"; done
  [[ $(systemctl show -p ActiveState --value unda-strategy.service) == inactive ]]
  static_manifest "$old_public" | cmp - "$backup/static"
  overlay_manifest "$previous" | cmp - "$backup/accounting"
}
check_services
nginx -t
# Do not change a configured allowlist or print service environment values.
admin_needed=0
pid=$(systemctl show -p MainPID --value "$name")
[[ $pid =~ ^[1-9][0-9]*$ && -r /proc/$pid/environ ]]
if [[ ! -e $drop ]] && ! grep -zq '^UNDA_STUDY_ADMINS=' "/proc/$pid/environ" &&
   ! grep -Eq '^[[:space:]]*UNDA_STUDY_ADMINS=' /etc/unda-accounts.env /etc/unda-flitt-test.env; then
  admin_needed=1
  printf '%s\n' '[Service]' 'Environment=UNDA_STUDY_ADMINS=george@theasylum.agency' > "$backup/next-admin"
fi

phase=sources
source_git diff --no-renames --name-only -z "$base" "$head" > "$backup/changed"
mapfile -d '' -t files < "$backup/changed"
for file in "${files[@]}"; do
  [[ $(source_git --literal-pathspecs ls-tree "$head" -- "$file") == 100*' blob '* ]]
  if source_git cat-file -e "$base:$file" 2>/dev/null; then
    source_git cat-file blob "$base:$file" | cmp - "$previous/$file" || {
      echo "UNDA_DRIFT $file" >&2; exit 1;
    }
  elif [[ -e $previous/$file ]]; then
    source_git cat-file blob "$head:$file" | cmp - "$previous/$file"
  fi
done
tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
tar -C "$previous" --exclude=./.next --exclude=./node_modules --exclude=./next-env.d.ts \
  --exclude=./tsconfig.tsbuildinfo --exclude='./.env*' -cf - . | tar -C "$tmp" -xf -
source_git --literal-pathspecs archive "$head" -- "${files[@]}" | tar -C "$tmp" -xf -
overlay_manifest "$tmp" | cmp - "$backup/accounting"
for migration in "${migrations[@]}"; do test -s "$tmp/db/migrations/$migration"; done
chown -R unda:unda "$tmp"
cd "$tmp"
run_logged(){
  local step=$1
  shift
  phase=$step
  echo "UNDA_$step"
  if ! "$@" > "$backup/$step.log" 2>&1; then
    echo "UNDA_FAIL $step ($backup/$step.log)" >&2
    grep -E 'error TS[0-9]+:|^Type error:|^not ok |^✖ |^\./(src|tests)/' "$backup/$step.log" | tail -6 | cut -c1-150 >&2 || true
    return 1
  fi
}
run_logged INSTALL app npm ci --prefer-offline --no-audit --no-fund --loglevel=error
run_logged PUBLIC_TEST app env -u DATABASE_URL UNDA_LAUNCH_FIXTURE="$old_public" node --test \
  tests/public-launch.test.mjs tests/google-privacy.test.mjs
checks=(tests/accounting.test.mts tests/ga-tags.test.mts tests/ga-matches.test.mts
  tests/ga-picker.test.mts tests/ga-client.test.mts tests/ga-report.test.mts tests/site-requests.test.mts
  tests/brand-overview.test.mts tests/cabinet-site-benefit.test.mts tests/cabinet-connections.test.mts
  tests/cabinet-portrait.test.mts tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts
  tests/cabinet-week.test.mts tests/cabinet-week-ui.test.mts tests/cabinet-discussion.test.mts
  tests/cabinet-discussion-ui.test.mts tests/free-study.test.mts tests/registration-plans.test.mts)
for file in "${files[@]}"; do
  if [[ $file == tests/*.test.mts && $file != *.integration.* && $file != *.live.* ]]; then checks+=("$file"); fi
done
mapfile -t tests < <(printf '%s\n' "${checks[@]}" | LC_ALL=C sort -u)
run_logged APP_TEST app env -u DATABASE_URL node --import tsx --test "${tests[@]}"
run_logged BUILD app npm run build
app mkdir -p .next/cache
overlay_manifest "$tmp" | cmp - "$backup/accounting"
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
stage=$(mktemp -d /var/www/unda-public/.launch.XXXXXXXX)
cp -a "$old_public/." "$stage/"
static_manifest "$stage" | cmp - "$backup/static"
chown -R unda:unda "$stage"
run_logged STATIC app node scripts/public/launch.mjs "$stage"
[[ -z $(find "$stage" ! -type f ! -type d -print -quit) ]]
chown -R root:root "$stage"
chmod -R a+rX,go-w "$stage"
unrelated(){
  (cd "$1" && find . -type f ! -path './index.html' ! -path './social/index.html' \
    ! -path './privacy/index.html' ! -path './terms/index.html' ! -path './assets/launch.js' \
    ! -path './assets/launch.css' -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
unrelated "$old_public" > "$backup/other"
unrelated "$stage" | cmp - "$backup/other"
for file in index.html social/index.html; do
  grep -Fq 'მიიღე უფასო კვლევა' "$stage/$file"
  grep -Fq 'id="launch-site"' "$stage/$file"
done
grep -Fq 'id="free-plan"' "$stage/social/index.html"
grep -Fq 'Google-მა დაადასტურა' "$stage/privacy/index.html"
test -s "$stage/assets/launch.css"
test -s "$stage/assets/launch.js"
static_manifest "$stage" > "$backup/next-static"
sed "s|root $old_public;|root $public_root;|" "$backup/public" > "$backup/next-public"
grep -Fq "root $public_root;" "$backup/next-public"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-accounts.service" > "$backup/next-unit"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-strategy.service" > "$backup/next-review"
cd "$repo"
check_services

phase=database
echo UNDA_BACKUP
app pg_dump -Fc -d unda > "$backup/unda.dump"
pg_restore -l "$backup/unda.dump" > "$backup/manifest"
grep -q 'TABLE .*brand_profiles ' "$backup/manifest"
grep -q 'TABLE .*auth_user ' "$backup/manifest"
ledger='SELECT name FROM schema_migrations ORDER BY name COLLATE "C"'
sql -c "$ledger" > "$backup/applied"
find "$previous/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort > "$backup/base"
find "$tmp/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort > "$backup/expected"
{ cat "$backup/base"; printf '%s\n' "${migrations[@]}"; } | cmp - "$backup/expected"
# A retry after a rollback can reuse the existing additive migrations.
if ! cmp -s "$backup/applied" "$backup/expected"; then
  cmp "$backup/applied" "$backup/base"
  digest=$(sha256sum < "$backup/base" | cut -d' ' -f1)
  args=(--single-transaction -c "SET LOCAL lock_timeout='5s'" -c 'LOCK TABLE schema_migrations IN EXCLUSIVE MODE')
  args+=(-c "DO \$\$ BEGIN
    IF (SELECT encode(sha256(convert_to(string_agg(name || chr(10), '' ORDER BY name COLLATE \"C\"),'UTF8')), 'hex') FROM schema_migrations)
        IS DISTINCT FROM '$digest' THEN RAISE EXCEPTION 'Migration ledger changed'; END IF;
  END \$\$")
  for migration in "${migrations[@]}"; do
    args+=(-f "$tmp/db/migrations/$migration" -c "INSERT INTO schema_migrations(name) VALUES ('$migration')")
  done
  sql "${args[@]}"
fi
sql -c "$ledger" | cmp - "$backup/expected"
sql -c 'SELECT owner_id, workspace_id, brand_id, status, duration_ms FROM free_studies LIMIT 0'
sql -c 'SELECT observed_at FROM study_windows LIMIT 0'
sql -c 'SELECT day, visit, admitted FROM study_daily_totals LIMIT 0'
sql -c 'SELECT owner_id, registered_at FROM study_friend_signups LIMIT 0'
echo UNDA_SCHEMA_OK
check_services
static_manifest "$stage" | cmp - "$backup/next-static"
mv -T "$tmp" "$release"
mv -T "$stage" "$public_root"

phase=switch
admin_installed=0
created_dir=0
public_installed=0
atomic_install(){
  local tmpfile
  tmpfile=$(mktemp "$(dirname "$2")/.unda-launch.XXXXXXXX")
  install -m 0644 "$1" "$tmpfile"
  mv -Tf "$tmpfile" "$2"
}
rollback(){
  local rc=$?
  trap - EXIT ERR
  if ((rc)); then
    set +e
    echo "UNDA_RESTORING $previous"
    atomic_install "$backup/review" "$worker"
    atomic_install "$backup/unit" "$unit"
    if ((admin_installed)); then rm -f -- "$drop"; fi
    if ((created_dir)); then rmdir "$dropdir" 2>/dev/null; fi
    if ((public_installed)); then atomic_install "$backup/public" "$pub"; nginx -t && systemctl reload nginx; fi
    systemctl daemon-reload
    systemctl restart "$name"
    echo "UNDA_ROLLBACK_CHECK $backup"
  fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
if ((admin_needed)); then
  [[ ! -e $drop && ! -L $drop && ! -L $dropdir ]]
  if [[ ! -d $dropdir ]]; then mkdir -m 0755 "$dropdir"; created_dir=1; fi
  admin_installed=1
  atomic_install "$backup/next-admin" "$drop"
fi
atomic_install "$backup/next-review" "$worker"
atomic_install "$backup/next-unit" "$unit"
systemctl daemon-reload
systemctl restart "$name"
https(){ curl --resolve app.unda.pro:443:127.0.0.1 --max-time 8 -sS -o /dev/null "$@"; }
login(){
  curl --max-time 6 -fs -H 'Host: app.unda.pro' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/login -o "$backup/probe" && grep -Fq 'Google-ით გაგრძელება' "$backup/probe"
}
phase=app_probe
for i in {1..15}; do login && break; sleep 1; done
login
systemctl is-active --quiet "$name"
systemctl is-active --quiet unda-strategy.timer
[[ $(systemctl show -p WorkingDirectory --value "$name") == "$release" ]]
[[ $(systemctl show -p WorkingDirectory --value unda-strategy.service) == "$release" ]]
if ((admin_installed)); then
  pid=$(systemctl show -p MainPID --value "$name")
  grep -zq '^UNDA_STUDY_ADMINS=george@theasylum\.agency$' "/proc/$pid/environ"
fi
[[ $(https -w '%{http_code}' https://app.unda.pro/login) == 200 ]]
[[ $(https -w '%{http_code}' https://app.unda.pro/register) == 200 ]]
[[ $(https -w '%{redirect_url}' https://app.unda.pro/cabinet) == https://app.unda.pro/login\?next=* ]]
for path in research 'research?website=unda.pro'; do
  [[ $(https -w '%{redirect_url}' "https://app.unda.pro/$path") == https://app.unda.pro/register\?next=* ]]
done
for path in cabinet/metrics cabinet/brand; do
  [[ $(https -w '%{http_code}' -X POST -H 'Origin: https://app.unda.pro' "https://app.unda.pro/$path") == 401 ]]
done
[[ $(https -w '%{http_code}' https://app.unda.pro/accounting) == 307 ]]
[[ $(https -w '%{http_code}' -H 'Origin: https://app.unda.pro' -H 'X-UNDA: accounting' -H 'Content-Type: application/json' -d '{"op":"view"}' https://app.unda.pro/accounting/action) == 401 ]]
systemctl is-active --quiet unda-bank-v2.socket
curl --resolve app.unda.pro:443:127.0.0.1 -fsS --max-time 8 https://app.unda.pro/privacy -o "$backup/privacy-app"
grep -Fq 'Google-მა დაადასტურა' "$backup/privacy-app"
echo UNDA_APP_AND_ACCOUNTING_OK
phase=public_probe
cmp "$backup/public" "$pub"
static_manifest "$old_public" | cmp - "$backup/static"
public_installed=1
atomic_install "$backup/next-public" "$pub"
nginx -t
systemctl reload nginx
public_check(){
  local route=$1 file=$2 attempt
  for attempt in {1..8}; do
    if curl --resolve unda.pro:443:127.0.0.1 -fsS --max-time 7 "https://unda.pro/$route" -o "$backup/probe" &&
        cmp -s "$backup/probe" "$public_root/$file"; then return 0; fi
    sleep 1
  done
  echo "Public HTTPS mismatch /$route" >&2
  return 1
}
public_check '' index.html
public_check social social/index.html
for page in terms privacy refunds; do public_check "$page" "$page/index.html"; done
for asset in launch.css launch.js; do public_check "assets/$asset" "assets/$asset"; done
cmp "$backup/site" "$site"
systemctl is-active --quiet "$name"
echo "UNDA_LAUNCH_OK ${head:0:12}"
