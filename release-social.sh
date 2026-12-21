#!/usr/bin/env bash
# ubuntu on unda-prod-01, clean copy of the reviewed study descendant.
# sudo bash release-social.sh inspect
# sudo bash release-social.sh <reviewed SHA or first 12+ hex digits>
# sudo bash /var/backups/unda-social.XXXXXXXX/release-social.sh rollback
# Only the web app and its existing review unit change. No SQL migrations,
# generic workers, model requests, publishing, payments or public-site edits.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
phase=preflight
trap 'printf "UNDA_STOP %s line %s\n" "$phase" "$LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
[[ $# == 1 ]]
cmd=$1
base=4beea770cd1b2b9735654541878a32a1790724f9
releases=/srv/unda/releases
web=unda-accounts.service
review=unda-strategy.service
timer=unda-strategy.timer
unit=/etc/systemd/system/$web
job=/etc/systemd/system/$review
clock=/etc/systemd/system/$timer
site=/etc/nginx/sites-enabled/unda-sandbox
pub=/etc/nginx/sites-enabled/unda-public
app_home=$(getent passwd unda | cut -d: -f6)
[[ -d $releases && ! -L $releases && -d $app_home ]]
script=$(realpath -e "$0")
repo=$(dirname "$script")
source_git(){ sudo -Hu ubuntu git -C "$repo" "$@"; }
app(){ sudo -Hu unda env -i PATH="$PATH" HOME="$app_home" USER=unda LOGNAME=unda LANG=C.UTF-8 NEXT_TELEMETRY_DISABLED=1 "$@"; }
workdir(){ systemctl show -p WorkingDirectory --value "$1"; }
valid_release(){
  [[ $1 =~ ^/srv/unda/releases/[a-f0-9]{12}$ && -d $1 && ! -L $1 && -s $1/.next/BUILD_ID ]]
}
for item in "$unit" "$job" "$clock" "$site" "$pub"; do [[ -f $item && ! -L $item ]]; done
active=$(workdir "$web")
valid_release "$active"
# Do not source or echo the contents of service environment files.
presence(){
  local pid name state
  pid=$(systemctl show -p MainPID --value "$web")
  [[ $pid =~ ^[1-9][0-9]*$ && -r /proc/$pid/environ ]]
  for name in OPENAI_API_KEY OPENAI_BRAND_MODEL OPENAI_PLANNING_MODEL OPENAI_CREATIVE_MODEL \
    OPENAI_CREATIVE_CRITIC_MODEL OPENAI_EXTRACTION_MODEL OPENAI_EXTRACTION_FALLBACK_MODEL \
    OPENAI_POST_PLANNER_MODEL OPENAI_POST_WRITER_MODEL OPENAI_POST_REVIEW_MODEL \
    OPENAI_CONTEXTUAL_NOTES_MODEL OPENAI_IMAGE_MODEL; do
    state=false
    if grep -zqE "^$name=[^[:space:]]" "/proc/$pid/environ"; then state=true
    else [[ $? == 1 ]]; fi
    printf '%s=%s\n' "$name" "$state"
  done
}
services(){
  local target=$1 svc
  [[ $(workdir "$web") == "$target" && $(workdir "$review") == "$target" ]]
  [[ $(systemctl show -p ActiveState --value "$review") == inactive ]]
  for svc in "$web" "$timer" unda-bank-v2.socket; do systemctl is-active --quiet "$svc"; done
  cmp "$target/scripts/auth/accounts.conf" "$site"
  cmp "$target/scripts/auth/unda-strategy.timer" "$clock"
  sed "s|RELEASE|$target|g" "$target/scripts/auth/unda-accounts.service" | cmp - "$unit"
  sed "s|RELEASE|$target|g" "$target/scripts/auth/unda-strategy.service" | cmp - "$job"
}
schema(){
  # Compare the ledger against the actual release including accounting's 0025–26.
  # Schema resolution only; no row reads from customer tables, no writes.
  app psql -XqAt -v ON_ERROR_STOP=1 -d unda <<'SQL'
BEGIN READ ONLY;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
SELECT name FROM schema_migrations ORDER BY name COLLATE "C";
SELECT id,workspace_id FROM brands LIMIT 0;
SELECT brand_id,archived,website,site_state FROM brand_profiles LIMIT 0;
SELECT workspace_id,state,cycle_end,demo_expired_at,demo_refund_at FROM sandbox_checkouts LIMIT 0;
SELECT owner_id,brand_id,status FROM free_studies LIMIT 0;
SELECT day,visit,admitted FROM study_daily_totals LIMIT 0;
SELECT brand_id,actor_id,kind,plan,frame FROM cabinet_strategy_events LIMIT 0;
SELECT brand_id,owner_id,week_start,body,accepted FROM cabinet_week_versions LIMIT 0;
SELECT brand_id,version,period,request_id FROM cabinet_discussions LIMIT 0;
SELECT brand_id,week_start,payload,reviewed_at FROM social_week_reviews LIMIT 0;
SELECT id,owner_user_id,brand_id,payload,lease_token,lease_until FROM social_strategies LIMIT 0;
SELECT id,owner_user_id,brand_id,week_start,version,payload FROM weekly_planning_runs LIMIT 0;
SELECT run_id,payload,approved_by_user_id FROM weekly_post_batches LIMIT 0;
SELECT id,run_id,post_key,slot,name,width,height FROM weekly_post_assets LIMIT 0;
SELECT source_weekly_run_id,post_key,brand_id FROM social_publication_inputs LIMIT 0;
SELECT publication_input_id,ordinal,weekly_post_asset_id FROM social_publication_input_assets LIMIT 0;
SELECT id,brand_id,publication_input_id FROM social_content_schedules LIMIT 0;
COMMIT;
SQL
}
ledger(){ find "$1/db/migrations" -name '*.sql' -printf '%f\n' | LC_ALL=C sort; }
atomic_unit(){
  local staged
  staged=$(mktemp "/etc/systemd/system/.unda-social.XXXXXXXX")
  install -m 0644 -o root -g root "$1" "$staged"
  mv -Tf "$staged" "$2"
}
login(){
  curl --noproxy '*' --max-time 6 -fs -H 'Host: app.unda.pro' -H 'X-Forwarded-Proto: https' \
    http://127.0.0.1:3000/login -o "$backup/probe" && grep -Fq 'Google-ით გაგრძელება' "$backup/probe"
}
ready(){
  local i
  for i in {1..25}; do if login; then return 0; fi; sleep 1; done
  return 1
}
https(){ curl --noproxy '*' --resolve app.unda.pro:443:127.0.0.1 --max-time 10 -sS -o /dev/null "$@"; }
smoke(){
  local origin=https://app.unda.pro
  [[ $(https -w '%{http_code}' "$origin/login") == 200 ]]
  [[ $(https -w '%{http_code}' "$origin/register") == 200 ]]
  [[ $(https -w '%{redirect_url}' "$origin/cabinet") == "$origin/login?next="* ]]
  [[ $(https -w '%{redirect_url}' "$origin/research") == "$origin/register?next="* ]]
  [[ $(https -w '%{http_code}' -H "Origin: $origin" -d 'action=insights.read' "$origin/cabinet/brand") == 401 ]]
  [[ $(https -w '%{http_code}' -H "Origin: $origin" -X POST "$origin/cabinet/metrics") == 401 ]]
  [[ $(https -w '%{http_code}' "$origin/accounting") == 307 ]]
  [[ $(https -w '%{http_code}' -H "Origin: $origin" -H 'X-UNDA: accounting' -H 'Content-Type: application/json' -d '{"op":"view"}' "$origin/accounting/action") == 401 ]]
}
restore(){
  # Restore deployed code and service definitions, never stale database contents.
  echo "UNDA_RESTORING $previous"
  atomic_unit "$backup/review" "$job" || return 1
  atomic_unit "$backup/unit" "$unit" || return 1
  systemctl daemon-reload || return 1
  systemctl restart "$web" || return 1
  ready || return 1
  [[ $(workdir "$web") == "$previous" && $(workdir "$review") == "$previous" ]] || return 1
  systemctl is-active --quiet "$web" || return 1
  echo "UNDA_ROLLBACK_OK $previous"
}
if [[ $cmd == inspect ]]; then
  echo "UNDA_ACTIVE $active"
  presence
  services "$active"
  schema | cmp - <(ledger "$active")
  echo UNDA_READINESS_OK
  exit 0
fi

exec 9>/run/lock/unda-public.lock
flock -n 9
if [[ $cmd == rollback ]]; then
  phase=manual_rollback
  backup=$repo
  [[ $backup =~ ^/var/backups/unda-social\.[a-zA-Z0-9]{8}$ && $(stat -c '%u:%a' "$backup") == 0:700 ]]
  previous=$(cat "$backup/previous")
  release=$(cat "$backup/release")
  valid_release "$previous"
  valid_release "$release"
  [[ $active == "$release" && $previous != "$active" ]]
  services "$release"
  cmp "$backup/next-unit" "$unit"
  cmp "$backup/next-review" "$job"
  sed "s|RELEASE|$previous|g" "$previous/scripts/auth/unda-accounts.service" | cmp - "$backup/unit"
  sed "s|RELEASE|$previous|g" "$previous/scripts/auth/unda-strategy.service" | cmp - "$backup/review"
  restore
  services "$previous"
  smoke
  exit 0
fi
[[ $cmd =~ ^[a-f0-9]{12,40}$ ]]
head=$(source_git rev-parse --verify HEAD)
[[ $head == "$cmd"* && $head != "$base" ]]
source_git merge-base --is-ancestor "$base" "$head"
source_git diff --quiet HEAD --
source_git show "$head:release-social.sh" | cmp - "$script"
previous=$active
release=$releases/${head:0:12}
if [[ $previous != "$releases/${base:0:12}" ]]; then
  echo "UNDA_UNEXPECTED_BASE $previous" >&2
  exit 1
fi
[[ ! -e $release && ! -L $release ]]
services "$previous"
static=$(sed -nE 's|^[[:space:]]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[[:space:]]*$|\1|p' "$pub")
[[ $static =~ ^/var/www/unda-public/cabinet-[a-f0-9]{12}$ && -d $static && ! -L $static ]]
[[ -z $(find "$previous" \( -name node_modules -o -name .next \) -prune -o ! -type f ! -type d -print -quit) ]]
overlay=(src/app/accounting src/lib/accounting scripts/accounting
  db/migrations/0025_accounting.sql db/migrations/0026_ledger_accounts.sql
  scripts/auth/accounts.conf src/app/cabinet/frame.tsx src/app/cabinet/palette.css src/app/page.tsx
  tests/accounting-db.test.mts tests/accounting.test.mts)
source_git diff --quiet "$base" "$head" -- "${overlay[@]}" db scripts/flitt scripts/auth scripts/public \
  scripts/db src/lib/billing src/app/sandbox src/app/payment src/app/_server/auth.ts \
  src/app/_server/sandbox.ts src/lib/auth package-lock.json public
source_git diff --quiet --no-renames --diff-filter=DT "$base" "$head" --
backup=$(mktemp -d /var/backups/unda-social.XXXXXXXX)
echo "CHECKPOINT $backup"
echo "UNDA_PREFLIGHT $previous -> ${head:0:12}"
printf '%s\n' "$previous" > "$backup/previous"
printf '%s\n' "$release" > "$backup/release"
cp -a "$unit" "$backup/unit"
cp -a "$job" "$backup/review"
cp -a "$pub" "$backup/public"
cp -a "$site" "$backup/site"
install -m 0700 "$script" "$backup/release-social.sh"
presence | tee "$backup/presence"
manifest(){
  local root=$1
  shift
  (cd "$root" && find "$@" -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
manifest "$static" . > "$backup/static"
manifest "$previous" "${overlay[@]}" > "$backup/accounting"
unchanged(){
  cmp "$backup/public" "$pub"
  cmp "$backup/site" "$site"
  manifest "$static" . | cmp - "$backup/static"
  manifest "$1" "${overlay[@]}" | cmp - "$backup/accounting"
}
phase=schema
ledger "$previous" > "$backup/expected"
schema | cmp - "$backup/expected"
echo UNDA_SCHEMA_OK

phase=sources
source_git diff --no-renames --name-only -z "$base" "$head" > "$backup/changed"
mapfile -d '' -t files < "$backup/changed"
checks=(tests/accounting.test.mts tests/ga-tags.test.mts tests/ga-matches.test.mts
  tests/ga-picker.test.mts tests/ga-client.test.mts tests/ga-report.test.mts tests/site-requests.test.mts
  tests/brand-overview.test.mts tests/cabinet-site-benefit.test.mts tests/cabinet-connections.test.mts
  tests/cabinet-portrait.test.mts tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts
  tests/cabinet-week.test.mts tests/cabinet-week-ui.test.mts tests/cabinet-discussion.test.mts
  tests/cabinet-discussion-ui.test.mts tests/free-study.test.mts tests/registration-plans.test.mts
  tests/study-metrics.test.mts tests/weekly-posts-ux.test.mts tests/social-strategy.test.mts)
# Detect drift only in paths we would replace. Keep unrelated overlays intact.
for file in "${files[@]}"; do
  case "$file" in
    src/*|scripts/*|docs/*|tests/*|evals/*|package.json|release-social.sh) ;;
    *) echo "UNDA_UNEXPECTED_PATH $file" >&2; exit 1 ;;
  esac
  [[ $file != *$'\n'* && $file != *$'\r'* && $file != *'.env'* ]]
  [[ $(source_git --literal-pathspecs ls-tree "$head" -- "$file") == 100*' blob '* ]]
  if source_git cat-file -e "$base:$file" 2>/dev/null; then
    source_git cat-file blob "$base:$file" | cmp - "$previous/$file" || {
      echo "UNDA_DRIFT $file" >&2; exit 1;
    }
  elif [[ -e $previous/$file ]]; then
    source_git cat-file blob "$head:$file" | cmp - "$previous/$file"
  fi
  if [[ $file == tests/*.test.mts && $file != *.integration.* && $file != *.live.* && $file != *-db.test.mts ]]; then
    checks+=("$file")
  fi
done
mapfile -t tests < <(printf '%s\n' "${checks[@]}" | LC_ALL=C sort -u)
tmp=$(mktemp -d "$releases/build.XXXXXXXX")
tar -C "$previous" --exclude=./.next --exclude=./node_modules --exclude=./next-env.d.ts \
  --exclude=./tsconfig.tsbuildinfo --exclude='./.env*' -cf - . | tar -C "$tmp" -xf -
source_git --literal-pathspecs archive "$head" -- "${files[@]}" | tar -C "$tmp" -xf -
# Only test commands may differ. No source package install hooks or dependencies may change.
node - "$previous/package.json" "$tmp/package.json" <<'JS'
const fs = require('node:fs'), assert = require('node:assert/strict')
function production(file) {
  const p = JSON.parse(fs.readFileSync(file,'utf8'))
  for (const key of Object.keys(p.scripts)) if (/^test(:|$)/.test(key)) delete p.scripts[key]
  return p
}
assert.deepStrictEqual(production(process.argv[2]),production(process.argv[3]))
JS
grep -Fq 'insights.' "$tmp/src/app/cabinet/brand/route.ts"
test -s "$tmp/src/infrastructure/postgres/cabinet-insights-store.ts"
test -s "$tmp/src/infrastructure/visuals/original-card.ts"
test -s "$tmp/src/blueprints/social/strategy/small-account.ts"
unchanged "$tmp"
manifest "$tmp" . > "$backup/staged"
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
run_logged APP_TEST app node --import tsx --test --test-concurrency=2 "${tests[@]}"
run_logged BUILD app npm run build
test -s .next/BUILD_ID
test -s .next/server/app/cabinet/brand/route.js
app mkdir -p .next/cache
chown -R root:unda "$tmp"
chmod -R g+rX,go-w "$tmp"
chown -R unda:unda "$tmp/.next/cache"
sha256sum -c --quiet "$backup/staged"
cd "$repo"
phase=checkpoint
unchanged "$tmp"
services "$previous"
# A private, read-only database checkpoint is for disaster recovery only.
(umask 077; app pg_dump -Fc --lock-wait-timeout=10s -d unda > "$backup/unda.dump")
pg_restore -l "$backup/unda.dump" > "$backup/tables"
for table in auth_user brand_profiles free_studies social_week_reviews cabinet_week_versions; do
  grep -q "TABLE .* $table " "$backup/tables"
done
schema | cmp - "$backup/expected"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-accounts.service" > "$backup/next-unit"
sed "s|RELEASE|$release|g" "$tmp/scripts/auth/unda-strategy.service" > "$backup/next-review"
services "$previous"
unchanged "$previous"
login
smoke
presence | cmp - "$backup/presence"
[[ ! -e $release && ! -L $release ]]
mv -T "$tmp" "$release"

phase=switch
on_exit(){
  local rc=$?
  trap - EXIT ERR INT TERM HUP
  if ((rc)); then
    set +e
    if ! restore; then
      echo "UNDA_ROLLBACK_NEEDS_ATTENTION $backup" >&2
    fi
  fi
  exit "$rc"
}
services "$previous"
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
atomic_unit "$backup/next-review" "$job"
atomic_unit "$backup/next-unit" "$unit"
systemctl daemon-reload
systemctl restart "$web"
phase=probe
ready
services "$release"
unchanged "$release"
presence | cmp - "$backup/presence"
smoke
# Direct Next route is internal. Public access uses authenticated /cabinet/brand.
[[ $(curl --noproxy '*' --max-time 8 -sS -o /dev/null -w '%{http_code}' \
  -H 'Host: app.unda.pro' -H 'X-Forwarded-Proto: https' \
  http://127.0.0.1:3000/api/social-strategy/insights) == 401 ]]
services "$release"
trap - EXIT ERR INT TERM HUP
echo "UNDA_SOCIAL_OK ${head:0:12} rollback: sudo bash $backup/release-social.sh rollback"
