#!/usr/bin/env bash
# ubuntu on unda-prod-01, clean copy of the reviewed research descendant.
# sudo bash release-research.sh inspect
# sudo bash release-research.sh <reviewed SHA or first 12+ hex digits> [current SHA prefix]
# sudo bash release-research.sh stats  # single pilot only, metadata, no content
# sudo bash /var/backups/unda-research.XXXXXXXX/release-research.sh rollback
# Only the web app and its existing review unit change. No SQL migrations,
# generic workers, model requests, publishing, payments or public-site edits.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
phase=preflight
trap 'printf "UNDA_STOP %s line %s\n" "$phase" "$LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
[[ $# == 1 || $# == 2 ]]
cmd=$1
baseline=903e53ba9717ee9e6e37082c1dd37efd215b7dd5
base=${2:-$baseline}
[[ $base =~ ^[0-9a-f]{12,40}$ ]]
if [[ $# == 2 ]]; then [[ $cmd =~ ^[0-9a-f]{12,40}$ ]]; fi
releases=/srv/unda/releases
web=unda-accounts.service
review=unda-strategy.service
timer=unda-strategy.timer
unit=/etc/systemd/system/$web
dropin=$unit.d/60-social.conf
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
for item in "$unit" "$dropin" "$job" "$clock" "$site" "$pub"; do [[ -f $item && ! -L $item ]]; done
active=$(workdir "$web")
valid_release "$active"
# Do not source or echo the contents of service environment files.
presence(){
  local pid name state
  pid=$(systemctl show -p MainPID --value "$web")
  [[ $pid =~ ^[1-9][0-9]*$ && -r /proc/$pid/environ ]]
  grep -zqE '^OPENAI_API_KEY=[^[:space:]]' "/proc/$pid/environ"
  for name in SOCIAL_STUDIO_ENABLED SOCIAL_CREATIVE_ENABLED SOCIAL_F1_ENABLED; do
    grep -zqx "$name=true" "/proc/$pid/environ"
  done
  for name in OPENAI_BRAND_MODEL OPENAI_PLANNING_MODEL OPENAI_CREATIVE_MODEL \
    OPENAI_CREATIVE_CRITIC_MODEL OPENAI_EXTRACTION_MODEL OPENAI_EXTRACTION_FALLBACK_MODEL \
    OPENAI_POST_PLANNER_MODEL OPENAI_POST_WRITER_MODEL OPENAI_POST_REVIEW_MODEL \
    OPENAI_CONTEXTUAL_NOTES_MODEL OPENAI_IMAGE_MODEL; do
    state=false
    if grep -zqE "^$name=[^[:space:]]" "/proc/$pid/environ"; then state=true
    else [[ $? == 1 ]]; fi
    case "$name" in
      OPENAI_CONTEXTUAL_NOTES_MODEL|OPENAI_IMAGE_MODEL|OPENAI_EXTRACTION_MODEL) ;;
      *) [[ $state == true ]] ;;
    esac
    printf '%s=%s\n' "$name" "$state"
  done
  echo UNDA_MODEL_ENABLED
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
SELECT owner_id,brand_id,status,input,result,error,attempt_id,lease_until FROM free_studies LIMIT 0;
SELECT id,"emailVerified" FROM auth_user LIMIT 0;
SELECT id,owner_user_id,brand_id,revision,status,step,payload FROM brand_discovery_sessions LIMIT 0;
SELECT session_id,step,validation_errors,created_at FROM brand_discovery_model_runs LIMIT 0;
SELECT strategy_id,payload,created_at FROM social_strategy_model_runs LIMIT 0;
SELECT run_id,step,validation_errors,created_at FROM weekly_planning_model_runs LIMIT 0;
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
  staged=$(mktemp "/etc/systemd/system/.unda-research.XXXXXXXX")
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
  [[ $(https -w '%{http_code}' "$origin/login?verified=1") == 200 ]]
  # Keep both rounds within the local nginx form burst limit.
  if [[ $phase == probe ]]; then
    [[ $(https -w '%{http_code}' -H 'Origin: https://example.invalid' -d 'action=preview' "$origin/research/action") == 403 ]]
    [[ $(https -w '%{http_code}' -H "Origin: $origin" -d 'action=preview' "$origin/research/action") =~ ^(303|401)$ ]]
    [[ $(https -w '%{http_code}' -H "Origin: $origin" -d 'action=studio.read' "$origin/cabinet/brand") == 401 ]]
  fi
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
if [[ $cmd == stats ]]; then
  app psql -XqAt -v ON_ERROR_STOP=1 -d unda <<'PILOT'
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
-- This diagnostic is restricted to the current, single new UNDA pilot.
-- It returns neither customer fields, raw model errors nor session identifiers.
WITH matches AS (
  SELECT owner_id,brand_id,status,error,input#>>'{flow,id}' AS flow_id,
         input#>>'{flow,stage}' AS stage,lease_until
  FROM free_studies
  WHERE input->>'name'='UNDA' AND input->>'website'='https://unda.pro/'
    AND input#>>'{flow,id}' IS NOT NULL
), target AS (
  SELECT * FROM matches WHERE (SELECT count(*) FROM matches)=1
), state AS (
  SELECT t.*, d.id discovery_id,d.status d_status,d.step d_step,
    s.id strategy_id,s.status s_status,w.id week_id,w.status w_status,w.step w_step,
    p.status p_status,p.step p_step
  FROM target t
  LEFT JOIN brand_discovery_sessions d
    ON d.id::text=t.flow_id AND d.owner_user_id=t.owner_id AND d.brand_id=t.brand_id
  LEFT JOIN social_strategies s
    ON s.id::text=t.flow_id AND s.owner_user_id=t.owner_id AND s.brand_id=t.brand_id
  LEFT JOIN weekly_planning_runs w
    ON w.id::text=t.flow_id AND w.owner_user_id=t.owner_id AND w.brand_id=t.brand_id
  LEFT JOIN weekly_post_batches p ON p.run_id=w.id
), calls AS (
  SELECT m.step,m.validation_errors AS issues,m.created_at
  FROM state f JOIN brand_discovery_model_runs m ON f.discovery_id=m.session_id
  UNION ALL
  SELECT 'social_strategy',m.payload->'validationErrors',m.created_at
  FROM state f JOIN social_strategy_model_runs m ON f.strategy_id=m.strategy_id
  UNION ALL
  SELECT m.step,m.validation_errors,m.created_at
  FROM state f JOIN weekly_planning_model_runs m ON f.week_id=m.run_id
), audit AS (
  SELECT created_at, CASE
    WHEN step IN ('understanding','audiences','buyer_decision','profiles','envelope',
      'social_strategy','weekly_strategy','post_channel_plan','audience_research',
      'creative_exploration','idea_axes','jury_reader','jury_owner','idea_shortlist',
      'why_strategist','idea_review','idea_adaptation','post_schedule','why_planner',
      'creative_critic','post_review','post_editorial') THEN step
    WHEN step ~ '^post_writer_p[0-9]+$' THEN 'post_writer'
    ELSE 'other' END AS stage,
    CASE WHEN issues='[]'::jsonb THEN 'ok'
      WHEN issues->>0='Invalid JSON' THEN 'json'
      WHEN issues->>0 LIKE '%: invalid text length' THEN 'length'
      WHEN issues->>0 LIKE '%: invalid item count' THEN 'count'
      WHEN issues->>0 LIKE 'output%' THEN 'schema'
      WHEN issues->>0 ~ '^\{"kind":"http","httpStatus":[0-9]{3},' THEN
        'http_'||substring(issues->>0 from '"httpStatus":([0-9]{3}),')
      WHEN issues->>0 ~ '^\{"kind":"(timeout|network|incomplete|protocol|lost_lease|unknown)"' THEN
        substring(issues->>0 from '"kind":"(timeout|network|incomplete|protocol|lost_lease|unknown)"')
      WHEN issues->>0 ILIKE '%citation%' OR issues->>0 ILIKE '%excerpt%' THEN 'source'
      ELSE 'contract' END AS issue
  FROM calls
), output AS (
  SELECT 0 AS ord,'NO_UNIQUE_PILOT' AS line WHERE NOT EXISTS (SELECT 1 FROM target)
  UNION ALL
  SELECT 1,concat('FREE ',status,' stage=',CASE WHEN stage IN
    ('start','queued','discovery','research','sources','brand','strategy','approval',
     'plan','planning','weekly','week','posts','creative','schedule','outline','writing',
     'report','ready','failed','done','confirmed','complete','completed') THEN stage ELSE '?' END,
    ' error=',coalesce(nullif(error,''),'none'),' expired=',coalesce(lease_until<now(),false))
  FROM state
  UNION ALL
  SELECT 2,concat('DISCOVERY ',coalesce(d_status,'-'),' ',d_step,' STRATEGY ',coalesce(s_status,'-')) FROM state
  UNION ALL
  SELECT 3,concat('PLAN ',coalesce(w_status,'-'),' ',w_step,' BATCH ',coalesce(p_status,'-'),' ',p_step) FROM state
  UNION ALL
  SELECT 4,concat('CALLS ',count(*),' issues=',count(*) FILTER(WHERE issue<>'ok'),
    ' copies=',count(*) FILTER(WHERE stage='post_writer')) FROM audit WHERE EXISTS (SELECT 1 FROM target)
    HAVING EXISTS (SELECT 1 FROM target)
  UNION ALL
  SELECT 5,concat(stage,' ',count(*),' ',string_agg(DISTINCT issue,',' ORDER BY issue))
    FROM audit GROUP BY stage
  UNION ALL
  (SELECT 6,concat('LATEST ',stage,' ',issue) FROM audit ORDER BY created_at DESC LIMIT 1)
) SELECT line FROM output ORDER BY ord,line;
COMMIT;
PILOT
  exit 0
fi
# A tightly scoped operator action. Explicitly supply the independently
# observed month/year pairs. Use the active root-owned release and keep all
# secrets in the same service environment as the production app.
if [[ $cmd == prices ]]; then
  [[ $(realpath -e "$active/release-research.sh") == "$active/release-research.sh" ]]
  cmp "$script" "$active/release-research.sh"
  services "$active"
  presence >/dev/null
  systemd-run --quiet --wait --pipe --collect --uid=unda --gid=unda --working-directory="$active" \
    -p EnvironmentFile=/etc/unda-social/openai.env -p NoNewPrivileges=true -p PrivateTmp=true \
    -p ProtectSystem=strict -p ProtectHome=yes -p LimitCORE=0 -p RuntimeMaxSec=600 \
    --setenv=OPENAI_BRAND_MODEL=gpt-6.3-astra \
    /usr/local/bin/node --import tsx --input-type=module <<'PRICES'
import pg from "pg"
import { reviewFirstPartyPrices } from "./src/worker/first-party-price-review.ts"
const pool = new pg.Pool({database:"unda",host:"/var/run/postgresql",user:"unda"})
try {
  const ok = await reviewFirstPartyPrices(pool,"249,2490,599,5990,1590,15900")
  console.log(ok?"UNDA_PRICES_REVIEWED":"UNDA_PRICES_NO_CHANGE")
} catch(e) {console.error("UNDA_PRICE_REVIEW_ERROR",e.name, e.code?.match(/^[0-9A-Z]{5}$/)?.[0]??"");process.exitCode=1}
finally {await pool.end()}
PRICES
  exit 0
fi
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
  [[ $backup =~ ^/var/backups/unda-research\.[a-zA-Z0-9]{8}$ && $(stat -c '%u:%a' "$backup") == 0:700 ]]
  previous=$(cat "$backup/previous")
  release=$(cat "$backup/release")
  valid_release "$previous"
  valid_release "$release"
  [[ $active == "$release" && $previous != "$active" ]]
  services "$release"
  cmp "$backup/dropin" "$dropin"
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
base=$(source_git rev-parse --verify "$base^{commit}")
source_git merge-base --is-ancestor "$baseline" "$base"
[[ $head == "$cmd"* && $head != "$base" ]]
source_git merge-base --is-ancestor "$base" "$head"
source_git diff --quiet HEAD --
source_git show "$head:release-research.sh" | cmp - "$script"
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
# Provisioning files were committed after the live app. They never ship
# in this patch and may not change relative to the reviewed setup revision.
source_git diff --quiet 9c3e56cb729cda203214da4dfa6f3ad69d6b5215 "$head" -- provision.sh scripts/openai-platform-api-key.mjs
source_git diff --quiet "$base" "$head" -- "${overlay[@]}" db scripts/flitt scripts/auth scripts/public \
  scripts/db src/lib/billing src/app/sandbox src/app/payment src/app/_server/auth.ts \
  src/app/_server/sandbox.ts package-lock.json public
source_git diff --quiet --no-renames --diff-filter=DT "$base" "$head" --
backup=$(mktemp -d /var/backups/unda-research.XXXXXXXX)
echo "CHECKPOINT $backup"
echo "UNDA_PREFLIGHT $previous -> ${head:0:12}"
printf '%s\n' "$previous" > "$backup/previous"
printf '%s\n' "$release" > "$backup/release"
cp -a "$unit" "$backup/unit"
cp -a "$dropin" "$backup/dropin"
cp -a "$job" "$backup/review"
cp -a "$pub" "$backup/public"
cp -a "$site" "$backup/site"
install -m 0700 "$script" "$backup/release-research.sh"
presence | tee "$backup/presence"
manifest(){
  local root=$1
  shift
  (cd "$root" && find "$@" -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
manifest "$static" . > "$backup/static"
manifest "$previous" "${overlay[@]}" > "$backup/accounting"
unchanged(){
  cmp "$backup/dropin" "$dropin"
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
source_git diff --no-renames --name-only -z "$base" "$head" -- . \
  ':(exclude)provision.sh' ':(exclude)scripts/openai-platform-api-key.mjs' > "$backup/changed"
mapfile -d '' -t files < "$backup/changed"
checks=(tests/accounting.test.mts tests/ga-tags.test.mts tests/ga-matches.test.mts
  tests/ga-picker.test.mts tests/ga-client.test.mts tests/ga-report.test.mts tests/site-requests.test.mts
  tests/brand-overview.test.mts tests/cabinet-site-benefit.test.mts tests/cabinet-connections.test.mts
  tests/cabinet-portrait.test.mts tests/cabinet-strategy.test.mts tests/cabinet-strategy-ui.test.mts
  tests/cabinet-week.test.mts tests/cabinet-week-ui.test.mts tests/cabinet-discussion.test.mts
  tests/cabinet-discussion-ui.test.mts tests/free-study.test.mts tests/registration-plans.test.mts
  tests/study-metrics.test.mts tests/weekly-posts-ux.test.mts tests/social-strategy.test.mts
  tests/study-screen.test.mts tests/brand-discovery.test.mts tests/weekly-planning.test.mts
  tests/cabinet-research-studio-ui.test.mts tests/cabinet-insights-ui.test.mts
  tests/f1-selection.test.mts tests/f1-schedule.test.mts tests/weekly-preparation.test.mts)
# Detect drift only in paths we would replace. Keep unrelated overlays intact.
for file in "${files[@]}"; do
  case "$file" in
    src/*|docs/*|tests/*|package.json|release-research.sh) ;;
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
test -s "$tmp/src/app/research/action/route.ts"
test -s "$tmp/src/app/_server/verification.ts"
test -s "$tmp/src/lib/brand/free-study.ts"
[[ ! -e $tmp/provision.sh && ! -e $tmp/scripts/openai-platform-api-key.mjs ]]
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
test -s .next/server/app/research/action/route.js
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
for table in auth_user brand_profiles free_studies social_week_reviews cabinet_week_versions brand_discovery_sessions social_strategies weekly_planning_runs weekly_post_batches; do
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
echo "UNDA_RESEARCH_OK ${head:0:12} rollback: sudo bash $backup/release-research.sh rollback"
