#!/bin/bash
set -euo pipefail
[[ $(hostname -s) == unda-prod-01 && $USER == ubuntu ]]
[[ $# == 0 || ( $# == 1 && $1 == apply ) ]]
git show HEAD:track.mts | cmp - track.mts
git show HEAD:t | cmp - t
# Run with the already deployed image processor and peer authentication.
exec sudo -Hu unda env -i PATH=/usr/local/bin:/usr/bin:/bin /bin/bash -c '
  cd /srv/unda/releases/14ef87f36fda
  exec node --input-type=module - "$@"
' track "${@}" < track.mts
