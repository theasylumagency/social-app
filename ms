#!/bin/bash
set -eu
exec sudo python3 -I scripts/meta-env.py "${1:-check}"
