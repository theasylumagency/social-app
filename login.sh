#!/usr/bin/env bash
# Deploy the verified accounts app and its matching public pages as one release.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
umask 022
die(){ echo "STOP $*" >&2; exit 1; }
[[ $EUID -eq 0 && -n "${SUDO_USER:-}" && $SUDO_USER != root ]] || die 'Use sudo from the checkout owner'
cd "$(dirname "$0")"
repo="$PWD"
source_git(){ sudo -Hu "$SUDO_USER" git -C "$repo" "$@"; }
app(){ sudo -Hu unda env PATH="$PATH" NEXT_TELEMETRY_DISABLED=1 "$@"; }
commit=$(source_git rev-parse --verify HEAD)
[[ $commit =~ ^[0-9a-f]{40}$ ]] || die 'Missing commit'
source_git diff --quiet HEAD -- || die 'Checkout contains local changes'
exec 9>/run/lock/unda-public.lock
flock -n 9 || die 'Another deployment is running'
name=unda-accounts
site=/etc/nginx/sites-enabled/unda-sandbox
unit=/etc/systemd/system/unda-accounts.service
release=/srv/unda/releases/${commit:0:12}
config=/etc/unda-accounts.env
testenv=/etc/unda-flitt-test.env
payments=unda-test-payments
units=/etc/systemd/system
for suffix in timer service; do
  managed=$units/$payments.$suffix
  [[ ! -L $managed ]] || die 'Unexpected payments unit'
  if [[ -e "$managed" ]];then grep -Fxq '# UNDA test payments' "$managed" || die 'Unmanaged payments service';fi
done
[[ -f $testenv && ! -L $testenv && $(stat -c '%a:%U' "$testenv") = 600:root ]] || die 'Run sudo bash prepare.sh first'
for key in FLITT_TEST_ID FLITT_TEST_KEY FLITT_VAULT_KEY; do
  grep -q "^${key}=." "$testenv" || die 'Missing test configuration'
done
pub=/etc/nginx/sites-enabled/unda-public
base=/var/www/unda-public/trial-0b251b1c3215
public_root=/var/www/unda-public/cabinet-${commit:0:12}
[[ -d "$base" && ! -L "$base" && -f "$pub" && ! -L "$pub" ]] || die 'Unexpected landing site'
grep -Fxq '# UNDA public pages. Managed release 993b1c6.' "$pub" || die 'Unmanaged public site'
grep -Eq '^    root /var/www/unda-public/(trial-0b251b1c3215|cabinet-[a-f0-9]{12});$' "$pub" || die 'Unexpected public root'
current=$(systemctl show -p WorkingDirectory --value "$name")
[[ "$current" =~ ^/srv/unda/releases/([a-f0-9]{12})$ ]] || die 'Unexpected current app'
source_git merge-base --is-ancestor "${BASH_REMATCH[1]}" "$commit" || die 'Unexpected deployment history'
test -x /usr/local/bin/node
test -s /srv/unda/app/.env.local
test -f "$site" && test ! -L "$site" || die 'Unexpected site'
grep -Eq '^# UNDA (isolated trial|verified accounts)$' "$site" || die 'Unmanaged site'
[[ ! -L "$unit" ]] || die 'Unexpected unit'
if [[ -e "$unit" ]]; then grep -Fxq '# UNDA verified accounts' "$unit" || die 'Unmanaged service'; fi
for item in unda-web unda-worker; do
    if systemctl is-active --quiet "$item"; then die "$item already running"; fi
done
nginx -t
if ! systemctl is-active --quiet "$name" && [[ -n $(ss -Hltn 'sport = :3000') ]]; then die 'Port 3000 in use'; fi
echo "UNDA_ACCOUNTS_BUILD ${commit:0:12}"
install -d -m 0755 /srv/unda/releases
if [[ ! -e "$release" ]];then
    tmp=$(mktemp -d /srv/unda/releases/build.XXXXXXXX)
    chown unda:unda "$tmp"
    source_git archive "$commit" | app tar -xf - -C "$tmp"
    cd "$tmp"
    app npm ci --prefer-offline --no-fund --no-audit --loglevel=error
    app npm run build
    app mkdir -p .next/cache
    chown -R root:unda "$tmp"
    chmod -R g+rX,go-w "$tmp"
    chown -R unda:unda "$tmp/.next/cache"
    cd "$repo"
    mv -T "$tmp" "$release"
fi
cd "$release"
# The running app and database remain intact if a test-only checkout cannot be proven.
systemd-run --quiet --wait --pipe --collect --uid=unda --gid=unda --working-directory="$release" \
  -p EnvironmentFile="$config" -p EnvironmentFile="$testenv" \
  /usr/local/bin/node scripts/flitt/probe.mjs
if [[ ! -e "$public_root" ]];then
    stage=$(mktemp -d /var/www/unda-public/.cabinet.XXXXXXXX)
    cp -a "$base/." "$stage/"
    chown -R unda:unda "$stage"
    app node scripts/public/update.mjs "$stage"
    chown -R root:root "$stage"
    chmod -R a+rX,go-w "$stage"
    mv -T "$stage" "$public_root"
fi
for page in terms privacy refunds; do
    grep -Fq '436259576' "$public_root/$page/index.html" || die "Invalid $page"
done
grep -Fq 'https://app.unda.pro/research' "$public_root/index.html" || die 'Missing free preview'
grep -Fq 'კაბინეტში გაგრძელება' "$public_root/social/index.html" || die 'Missing checkout'
if [[ ! -e "$config" ]]; then
    echo 'Configuring UNDA locally. Entries stay hidden. Empty input cancels.'
    python3 -I "$repo/scripts/auth/settings.py"
fi
[[ -f "$config" && ! -L "$config" && $(stat -c '%a:%U' "$config") = 600:root ]] || die 'Unexpected settings permissions'
for key in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET RESEND_API_KEY BETTER_AUTH_SECRET DATABASE_URL;do grep -q "^${key}=." "$config" || die "missing $key";done
backup=$(mktemp -d /var/backups/unda-accounts.XXXXXXXX)
echo "CHECKPOINT $backup"
had_timer=0
systemctl is-active --quiet "$payments.timer" && had_timer=1
for suffix in timer service;do
  if [[ -e "$units/$payments.$suffix" ]];then cp -a "$units/$payments.$suffix" "$backup/$payments.$suffix";fi
done
cp -a "$site" "$backup/site"
cp -a "$pub" "$backup/public"
awk -v root="$public_root" '
    /^    location = \x2f(terms|privacy|refunds)\x2f? / {next}
    /^    root \/var\/www\/unda-public\// {
        print "    root "root";"
        split("terms privacy refunds", paths, " ")
        for(i=1;i<=3;i++){
            page=paths[i]
            print "    location = /"page" { try_files /"page"/index.html =404; }"
            print "    location = /"page"/ { try_files /"page"/index.html =404; }"
        }
        next
    }
    {print}
' "$pub" > "$backup/next-public"
if [[ -e "$unit" ]]; then cp -a "$unit" "$backup/unit"; fi
app pg_dump -Fc -d unda > "$backup/unda.dump"
pg_restore -l "$backup/unda.dump" > "$backup/manifest"
grep -q 'TABLE .*auth_user' "$backup/manifest" || die 'Unexpected backup'
app node --env-file=/srv/unda/app/.env.local scripts/db/migrate.mjs
sed "s|RELEASE|$release|g" scripts/auth/unda-accounts.service > "$backup/next-unit"
old=0
systemctl is-active --quiet "$name" && old=1
rollback(){
    rc=$?
    trap - EXIT
    if ((rc));then
        set +e
        echo "RESTORING $backup"
        systemctl disable --now "$payments.timer" 2>/dev/null
        for suffix in timer service;do
          if [[ -e "$backup/$payments.$suffix" ]];then cp -a "$backup/$payments.$suffix" "$units/$payments.$suffix"
          else rm -f -- "$units/$payments.$suffix";fi
        done
        cp -a "$backup/site" "$site"
        cp -a "$backup/public" "$pub"
        if (( !old ));then systemctl disable --now "$name";fi
        if [[ -e "$backup/unit" ]]; then cp -a "$backup/unit" "$unit";else rm -f -- "$unit";fi
        systemctl daemon-reload
        if ((had_timer));then systemctl enable --now "$payments.timer";fi
        if ((old));then systemctl restart "$name";else systemctl enable --now unda-sandbox;fi
        nginx -t && systemctl reload nginx
    fi
    exit "$rc"
}
trap rollback EXIT
if ((had_timer));then systemctl stop "$payments.timer";fi
sed "s|RELEASE|$release|g" scripts/flitt/unda-test-payments.service >"$backup/next-payments"
install -m 0644 "$backup/next-payments" "$units/$payments.service"
install -m 0644 scripts/flitt/unda-test-payments.timer "$units/$payments.timer"
install -m 0644 "$backup/next-unit" "$unit"
systemctl daemon-reload
systemctl restart "$name"
local_test(){
    curl -fs --max-time 7 -H 'Host: app.unda.pro' -H 'X-Forwarded-Proto: https' "http://127.0.0.1:3000/$1" -o "$backup/response" &&
    grep -Fq "$2" "$backup/response"
}
for i in {1..12}; do local_test login 'Google-ით გაგრძელება' && break; sleep 1;done
local_test login 'Google-ით გაგრძელება' || die 'Local authentication failed'
local_test 'register?next=%2Fsandbox%3Fplan%3Dstudio%26period%3Dyear' '5990' || die 'Local plan failed'
systemctl enable "$name"
install -m 0644 scripts/auth/accounts.conf "$site"
install -m 0644 "$backup/next-public" "$pub"
nginx -t
systemctl reload nginx
check(){
    for i in {1..6};do
        if curl --resolve app.unda.pro:443:127.0.0.1 -fs --max-time 6 "https://app.unda.pro/$1" -o "$backup/probe" && grep -Fq "$2" "$backup/probe";then return 0;fi
        sleep 1
    done
    die "HTTPS $1"
}
check login 'Google-ით გაგრძელება'
check register 'შენი სახელი'
check forgot-password 'პაროლის აღდგენა'
check api/auth/get-session 'null'
check research 'კვლევის დაწყება'
for page in terms privacy refunds;do check "$page" '436259576';done
code=$(curl --resolve app.unda.pro:443:127.0.0.1 -sS --max-time 7 -X POST -H 'Origin: https://app.unda.pro' -o /dev/null -w '%{http_code}' 'https://app.unda.pro/api/social/connections/facebook')
[[ "$code" == 401 ]] || die 'Unexpected social API guard'
for path in '' social terms privacy refunds;do
    curl --resolve unda.pro:443:127.0.0.1 -fsS --max-time 8 "https://unda.pro/$path" -o "$backup/probe"
    cmp -s "$backup/probe" "$public_root/$path/index.html" || die "Public HTTPS /$path"
done
url=$(curl -sS --resolve app.unda.pro:443:127.0.0.1 -o /dev/null -w '%{redirect_url}' 'https://app.unda.pro/cabinet')
[[ $url == https://app.unda.pro/login\?next=* ]] || die 'Unexpected cabinet redirect'
url=$(curl -sS --resolve app.unda.pro:443:127.0.0.1 -o /dev/null -w '%{redirect_url}' 'https://app.unda.pro/sandbox/start?plan=solo&period=month')
[[ $url == https://app.unda.pro/register\?next=* ]] || die 'Unexpected start redirect'
systemctl is-active --quiet "$name"
for entry in callback subscription chargeback; do
    code=$(curl --resolve app.unda.pro:443:127.0.0.1 -sS --max-time 7 -H 'Content-Type: application/json' -d '{}' -o /dev/null -w '%{http_code}' "https://app.unda.pro/payment/$entry")
    [[ $code == 403 ]] || die "Unsigned $entry not rejected: $code"
done
for entry in success decline result; do
    url=$(curl --resolve app.unda.pro:443:127.0.0.1 -sS --max-time 7 -X POST -o /dev/null -w '%{redirect_url}' "https://app.unda.pro/payment/$entry")
    [[ $url == 'https://app.unda.pro/sandbox?result=1' ]] || die "Broken $entry"
done
systemctl enable --now "$payments.timer"
systemctl start "$payments.service"
systemctl is-active --quiet "$payments.timer"
systemctl disable --now unda-sandbox
echo "UNDA_FLITT_TEST_OK ${commit:0:12}"
echo "UNDA_CABINET_OK ${commit:0:12}"
