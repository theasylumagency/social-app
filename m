#!/bin/bash
set -euo pipefail
exec sudo python3 -I -B m.py "$@"
