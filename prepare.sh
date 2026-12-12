#!/usr/bin/env bash
set -Eeuo pipefail
set +x
umask 077
export PATH=/usr/local/bin:/usr/bin:/bin
cd "$(dirname "$0")"
[[ $EUID == 0 && $(hostname -s) == unda-prod-01 && -t 0 ]] || exit 1
exec 9>/run/lock/unda-public.lock
flock -n 9
file=/etc/unda-flitt-test.env
[[ ! -e $file && ! -L $file ]] || { echo "Already configured"; exit 1; }
tmp=$(mktemp /etc/unda-flitt-test.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
read -rs -p 'UNDA TEST merchant ID (hidden): ' id
echo
[[ $id =~ ^[0-9]{5,12}$ && $id != 1549901 ]] || exit 1
read -rs -p 'UNDA TEST payment key (hidden): ' key
echo
[[ $key =~ ^[a-zA-Z0-9_-]{16,128}$ ]] || exit 1
printf 'FLITT_TEST_ID=%s\nFLITT_TEST_KEY=%s\nFLITT_VAULT_KEY=%s\n' "$id" "$key" "$(openssl rand -hex 32)" >"$tmp"
unset key id
export BILLING_MODE=flitt-sandbox
node --env-file="$tmp" scripts/flitt/probe.mjs
mv -T "$tmp" "$file"
echo UNDA_TEST_CONFIGURATION_READY
