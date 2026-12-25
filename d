#!/bin/bash
set -eu
exec sudo python3 -I -B domain-tag.py "$@"
