#!/usr/bin/env bash
# Run from a separate reviewed checkout on unda-prod-01, as ubuntu.
# sudo bash release-analytics.sh check
# sudo bash release-analytics.sh prepare <reviewed SHA or first 12+ hex digits>
# sudo bash release-analytics.sh switch <same SHA>
# sudo bash release-analytics.sh rollback <same SHA>
# Only switch and rollback install configuration or restart services.
# No migrations, live credentials, outbound tag calls or payment actions.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
phase=preflight
trap 'echo "UNDA_ANALYTICS_STOP $phase line $LINENO" >&2' ERR
[[ $EUID == 0 && ${SUDO_USER:-} == ubuntu && $(hostname -s) == unda-prod-01 ]]
cmd=${1:-}
[[ ($cmd == check && $# == 1) || ($cmd =~ ^(prepare|switch|rollback)$ && $# == 2 && $2 =~ ^[a-f0-9]{12,40}$) ]]
exec 9>/run/lock/unda-public.lock
flock -n 9
script=$(realpath -e "$0")
repo=$(dirname "$script")
base=14e962156f3692a0a68e9e85b48788e3e35b7adf
web=unda-accounts.service
review=unda-strategy.service
timer=unda-strategy.timer
unit=/etc/systemd/system/$web
worker=/etc/systemd/system/$review
site=/etc/nginx/sites-enabled/unda-sandbox
pub=/etc/nginx/sites-enabled/unda-public
for path in "$unit" "$worker" "$site" "$pub"; do [[ -f $path && ! -L $path ]]; done
source_git(){ sudo -Hu ubuntu git -C "$repo" "$@"; }
app_home=$(getent passwd unda | cut -d: -f6)
app(){ sudo -Hu unda env -i HOME="$app_home" USER=unda LOGNAME=unda LANG=C.UTF-8 PATH="$PATH" NEXT_TELEMETRY_DISABLED=1 "$@"; }
working(){ systemctl show -p WorkingDirectory --value "$1"; }
public_root(){ sed -nE 's|^[[:space:]]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[[:space:]]*$|\1|p' "$pub"; }
active=$(working "$web")
static=$(public_root)
valid(){
  [[ $1 =~ ^/srv/unda/releases/[a-f0-9]{12}$ && -d $1 && ! -L $1 && -s $1/.next/BUILD_ID ]]
  [[ $2 =~ ^/var/www/unda-public/cabinet-[a-f0-9]{12}$ && -d $2 && ! -L $2 && -s $2/privacy/index.html ]]
}
healthy(){
  valid "$1" "$2"
  [[ $(working "$web") == "$1" && $(working "$review") == "$1" && $(public_root) == "$2" ]]
  [[ $(systemctl show -p ActiveState --value "$review") == inactive ]]
  systemctl is-active --quiet "$web"
  systemctl is-active --quiet "$timer"
  systemctl is-active --quiet unda-bank-v2.socket
  cmp "$1/scripts/auth/accounts.conf" "$site"
}
https(){
  curl --noproxy '*' --resolve "$1:443:127.0.0.1" --max-time 10 -fsS "https://$1/$2" -o "$3" -w '%{http_code}' | grep -qx 200
}
if [[ $cmd == check ]]; then
  echo "APP $active PUBLIC $static"
  healthy "$active" "$static"
  nginx -t
  for url in unda.pro/ app.unda.pro/login; do
    echo "$url"
    curl --noproxy '*' --resolve "${url%%/*}:443:127.0.0.1" --max-time 10 -fsS -o /dev/null -D - "https://$url" |
      grep -iE '^HTTP/|^content-security-policy:'
  done
  echo UNDA_ANALYTICS_CHECK_OK
  exit 0
fi

short=${2:0:12}
release=/srv/unda/releases/$short
public=/var/www/unda-public/cabinet-$short
checkpoint=/var/backups/unda-analytics-$short
# Hash all static files and the app release except generated caches/dependencies.
manifest(){
  (cd "$1" && find . \( -path ./node_modules -o -path ./.next/cache \) -prune -o -type f -print0 |
    LC_ALL=C sort -z | xargs -0 -r sha256sum)
}
assert_old(){
  healthy "$previous" "$original"
  cmp "$backup/unit" "$unit"
  cmp "$backup/worker" "$worker"
  cmp "$backup/public" "$pub"
  cmp "$backup/site" "$site"
  manifest "$original" | cmp - "$backup/static"
  manifest "$previous" | cmp - "$backup/active"
}
run_logged(){
  phase=$1
  shift
  echo "UNDA_ANALYTICS_$phase"
  if ! "$@" > "$backup/$phase.log" 2>&1; then
    echo "UNDA_ANALYTICS_FAILED $backup/$phase.log" >&2
    grep -E 'error TS[0-9]+:|^Type error:|^not ok |^✖ |^Error:|^\./(src|tests)/' "$backup/$phase.log" | tail -6 | cut -c1-180 >&2 || true
    return 1
  fi
}

if [[ $cmd == prepare ]]; then
  head=$(source_git rev-parse --verify HEAD)
  [[ $head == "$2"* && $head != "$base" ]]
  source_git merge-base --is-ancestor "$base" "$head"
  source_git show "$head:release-analytics.sh" | cmp - "$script"
  source_git diff --quiet --no-renames --diff-filter=DT "$base" "$head" --
  previous=$active
  original=$static
  healthy "$previous" "$original"
  nginx -t
  for path in "$release" "$public" "$checkpoint"; do [[ ! -e $path && ! -L $path ]]; done
  [[ -z $(find "$original" ! -type f ! -type d -print -quit) ]]
  [[ -z $(find "$previous" \( -name node_modules -o -name .next \) -prune -o ! -type f ! -type d -print -quit) ]]
  backup=$(mktemp -d /var/backups/unda-analytics.XXXXXXXX)
  echo "UNDA_PREPARE $short $backup"
  printf '%s\n' "$previous" > "$backup/previous"
  printf '%s\n' "$original" > "$backup/original"
  printf '%s\n' "$head" > "$backup/commit"
  cp "$script" "$backup/release-analytics.sh"
  cp "$unit" "$backup/unit"
  cp "$worker" "$backup/worker"
  cp "$pub" "$backup/public"
  cp "$site" "$backup/site"
  manifest "$previous" > "$backup/active"
  manifest "$original" > "$backup/static"
  phase=sources
  source_git diff --no-renames --name-only -z "$base" "$head" > "$backup/files"
  mapfile -d '' -t changed < "$backup/files"
  tests=(tests/google-privacy.test.mjs tests/public-analytics.test.mjs tests/unda-analytics.test.mjs)
  for path in "${changed[@]}"; do
    case "$path" in
      release-analytics.sh|public/unda-analytics.js|scripts/public/analytics.mjs|scripts/public/launch.mjs|scripts/public/policies.mjs|\
      src/app/layout.tsx|src/app/measurement.tsx|src/lib/measurement-receipts.ts|src/lib/auth/create-auth.ts|\
      'src/app/(auth)/auth-form.tsx'|src/app/research/action/route.ts|src/app/research/study-view.tsx|src/app/cabinet/subscription.tsx|\
      tests/public-offer.test.mjs|tests/google-privacy.test.mjs|tests/public-analytics.test.mjs|tests/unda-analytics.test.mjs|docs/*.md) ;;
      tests/*measurement*.test.mts|tests/*analytics*.test.mts) tests+=("$path") ;;
      *) echo "UNEXPECTED_PATH $path" >&2; exit 1 ;;
    esac
    [[ $(source_git --literal-pathspecs ls-tree "$head" -- "$path") == 100*' blob '* ]]
  done
  source_git diff --no-ext-diff --no-textconv --binary --no-renames "$base" "$head" > "$backup/change.patch"
  tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
  stage=$(mktemp -d /var/www/unda-public/.analytics.XXXXXXXX)
  tar -C "$previous" --exclude=./.next --exclude=./node_modules --exclude=./next-env.d.ts \
    --exclude=./tsconfig.tsbuildinfo --exclude='./.env*' --exclude=./.git -cf - . | tar -C "$tmp" -xf -
  # Apply hunks to the active sources. This keeps separately deployed work,
  # including accounting and LinkedIn, and fails on overlapping edits.
  git -C "$tmp" apply --check "$backup/change.patch"
  git -C "$tmp" apply "$backup/change.patch"
  cmp "$tmp/package.json" "$previous/package.json"
  cmp "$tmp/package-lock.json" "$previous/package-lock.json"
  test -s "$tmp/public/unda-analytics.js"
  grep -Fq 'unda-analytics.js' "$tmp/src/app/layout.tsx"
  cp -a "$original/." "$stage/"
  manifest "$stage" | cmp - "$backup/static"
  phase=config
  # Keep the live allowlist, limits and all pre-existing headers intact.
  # App requests reach Next's public directory through the existing proxy.
  python3 - "$backup" "$previous" "$original" "$release" "$public" "$tmp" <<'PY'
from pathlib import Path
import base64, hashlib, re, sys
backup, previous, original, release, public = sys.argv[1:6]
root = Path(backup)
for name in ('unit','worker','site','public'):
    source = (root/name).read_text()
    if name in ('unit','worker'):
        if 'WorkingDirectory=' + previous not in source: raise SystemExit('Unexpected '+name)
        target = source.replace(previous,release)
    elif name == 'site':
        marker = r'account-mark\.svg'
        if source.count(marker) != 1 or 'unda-analytics' in source: raise SystemExit('Unexpected app allowlist')
        target = source.replace(marker,marker + r'|unda-analytics\.js')
    else:
        marker = 'root ' + original + ';'
        if source.count(marker) != 1 or 'unda-analytics' in source: raise SystemExit('Unexpected public configuration')
        target = source.replace(marker, 'root ' + public + ';\n    location = /unda-analytics.js { try_files $uri =404; }')
        # Only the UNDA loader's exact shadow styles and GTM's three fixed
        # dispatcher bodies. No generic allowance for inline code or eval.
        policy = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
        if source.count(policy) != 1: raise SystemExit('Review changed public CSP before deployment')
        def digest(text):
            return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode() + "'"
        controller = Path(sys.argv[6], 'public/unda-analytics.js').read_text()
        styles = re.findall(r'<style>(.*?)</style>', controller, re.S)
        if len(styles) != 1: raise SystemExit('Missing exact consent styles')
        tags = ('G-W0BNR107W7', '1146997304874892', 'zwx5vmbr80')
        if not all(item in controller for item in tags): raise SystemExit('Review changed GTM tags')
        dispatch = [digest('window.dispatchEvent(new CustomEvent("unda:tag",{detail:"'+item+'"}));') for item in tags]
        scripts = "https://www.googletagmanager.com https://www.clarity.ms https://scripts.clarity.ms https://connect.facebook.net"
        resources = ("https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com "
                     "https://*.clarity.ms https://c.bing.com https://www.facebook.com https://connect.facebook.net")
        extended = (policy + "; script-src 'self' " + scripts + ' ' + ' '.join(dispatch)
                    + "; style-src 'self' " + digest(styles[0]) + "; img-src 'self' " + resources
                    + "; connect-src 'self' " + resources)
        target = target.replace(policy,extended)
    (root/('next-'+name)).write_text(target)
PY
  cp "$backup/next-site" "$tmp/scripts/auth/accounts.conf"
  # Validate both candidate vhosts in a private copy of the nginx include tree.
  mkdir "$backup/sites"
  for vhost in /etc/nginx/sites-enabled/*; do
    case "$vhost" in
      "$site") cp "$backup/next-site" "$backup/sites/unda-sandbox" ;;
      "$pub") cp "$backup/next-public" "$backup/sites/unda-public" ;;
      *) ln -s "$vhost" "$backup/sites/" ;;
    esac
  done
  sed "s|/etc/nginx/sites-enabled/\\*;|$backup/sites/*;|" /etc/nginx/nginx.conf > "$backup/nginx.conf"
  grep -Fq "$backup/sites/*;" "$backup/nginx.conf"
  nginx -t -c "$backup/nginx.conf"
  phase=build
  # Dependencies are unchanged. Make a separate copy; never modify live files.
  [[ -d $previous/node_modules && ! -L $previous/node_modules ]]
  cp -a --reflink=auto "$previous/node_modules" "$tmp/node_modules"
  chown -R unda:unda "$tmp" "$stage"
  cd "$tmp"
  run_logged TEST app node --import tsx --test "${tests[@]}"
  run_logged STATIC app node scripts/public/analytics.mjs "$stage"
  cmp "$stage/unda-analytics.js" public/unda-analytics.js
  for path in index.html social/index.html terms/index.html privacy/index.html refunds/index.html; do
    grep -Fq '<script defer src="/unda-analytics.js?v=' "$stage/$path"
  done
  grep -Fq 'id="part-11"' "$stage/privacy/index.html"
  run_logged BUILD app npm run build
  test -s .next/BUILD_ID
  app mkdir -p .next/cache
  cd "$repo"
  chown -R root:unda "$tmp"
  chmod -R g+rX,go-w "$tmp"
  chown -R unda:unda "$tmp/.next/cache"
  [[ -z $(find "$stage" ! -type f ! -type d -print -quit) ]]
  chown -R root:root "$stage"
  chmod -R a+rX,go-w "$stage"
  phase=checkpoint
  cmp "$tmp/scripts/auth/accounts.conf" "$backup/next-site"
  manifest "$tmp" > "$backup/next-active"
  manifest "$stage" > "$backup/next-static"
  assert_old
  mv -T "$tmp" "$release"
  mv -T "$stage" "$public"
  mv -T "$backup" "$checkpoint"
  echo "UNDA_ANALYTICS_PREPARED $short"
  exit 0
fi

phase=validate
backup=$checkpoint
[[ -d $backup && ! -L $backup && $(stat -c '%u:%a' "$backup") == 0:700 ]]
[[ $(cat "$backup/commit") == "$2"* ]]
cmp "$script" "$backup/release-analytics.sh"
previous=$(cat "$backup/previous")
original=$(cat "$backup/original")
valid "$previous" "$original"
valid "$release" "$public"

install_one(){
  local tmpfile
  tmpfile=$(mktemp "$(dirname "$2")/.unda-analytics.XXXXXXXX") || return 1
  install -o root -g root -m 0644 "$1" "$tmpfile" || return 1
  mv -Tf "$tmpfile" "$2"
}
install_config(){
  install_one "$backup/$1-worker" "$worker" || return 1
  install_one "$backup/$1-unit" "$unit" || return 1
  install_one "$backup/$1-site" "$site" || return 1
  install_one "$backup/$1-public" "$pub" || return 1
}
ready(){
  local n
  for n in {1..25}; do
    if https app.unda.pro login "$backup/login" && grep -Fq 'Google-ით გაგრძელება' "$backup/login"; then return 0; fi
    sleep 1
  done
  return 1
}
restore(){
  echo "UNDA_ANALYTICS_RESTORING $previous"
  install_one "$backup/worker" "$worker" || return 1
  install_one "$backup/unit" "$unit" || return 1
  install_one "$backup/site" "$site" || return 1
  install_one "$backup/public" "$pub" || return 1
  nginx -t || return 1
  systemctl daemon-reload || return 1
  systemctl reload nginx || return 1
  systemctl restart "$web" || return 1
  ready || return 1
  [[ $(working "$web") == "$previous" && $(working "$review") == "$previous" ]] || return 1
  https unda.pro '' "$backup/probe" || return 1
  cmp "$backup/probe" "$original/index.html" || return 1
  echo UNDA_ANALYTICS_ROLLED_BACK
}
if [[ $cmd == rollback ]]; then
  phase=rollback
  healthy "$release" "$public"
  cmp "$backup/next-worker" "$worker"
  cmp "$backup/next-unit" "$unit"
  cmp "$backup/next-site" "$site"
  cmp "$backup/next-public" "$pub"
  manifest "$previous" | cmp - "$backup/active"
  manifest "$original" | cmp - "$backup/static"
  restore
  exit 0
fi

assert_old
manifest "$release" | cmp - "$backup/next-active"
manifest "$public" | cmp - "$backup/next-static"
nginx -t
https app.unda.pro login "$backup/probe"
grep -Fq 'Google-ით გაგრძელება' "$backup/probe"
https unda.pro '' "$backup/probe"
cmp "$backup/probe" "$original/index.html"
assert_old
phase=switch
on_exit(){
  local rc=$?
  trap - EXIT ERR INT TERM HUP
  if ((rc)); then
    set +e
    if ! restore; then echo "UNDA_ANALYTICS_ROLLBACK_NEEDS_ATTENTION $backup" >&2; fi
  fi
  exit "$rc"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
install_config next
nginx -t
systemctl daemon-reload
systemctl restart "$web"
ready
systemctl reload nginx
phase=probe
# Allow old nginx workers to finish in-flight requests.
for i in {1..10}; do
  if https unda.pro unda-analytics.js "$backup/probe" && cmp -s "$public/unda-analytics.js" "$backup/probe"; then break; fi
  sleep 1
done
for host in unda.pro app.unda.pro; do
  https "$host" unda-analytics.js "$backup/probe"
  cmp "$backup/probe" "$release/public/unda-analytics.js"
  https "$host" privacy "$backup/probe"
  grep -Fq 'id="part-11"' "$backup/probe"
  grep -Fq 'id="part-9"' "$backup/probe"
  grep -Fq '/unda-analytics.js' "$backup/probe"
done
for route in login register; do
  https app.unda.pro "$route" "$backup/probe"
  grep -Fq '/unda-analytics.js' "$backup/probe"
done
for path in index.html social/index.html privacy/index.html terms/index.html refunds/index.html; do
  route=${path%index.html}
  https unda.pro "${route%/}" "$backup/probe"
  cmp "$backup/probe" "$public/$path"
done
healthy "$release" "$public"
trap - EXIT ERR INT TERM HUP
echo "UNDA_ANALYTICS_LIVE $short"
echo "Rollback: sudo bash $backup/release-analytics.sh rollback $short"
