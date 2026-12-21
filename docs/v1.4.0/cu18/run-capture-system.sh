#!/bin/bash
# cu18 step 3: runs capture.mjs cases as SYSTEM through capture-task.ps1. usage: run-capture-system.sh <name> 'label|model|effort|extraJson'...
set -eu
cd "$(dirname "$0")"
name="$1"; shift
printf '%s\n' "$@" > /tmp/cu18-cases.txt
ps="$(sed -e "s|__NAME__|$name|" capture-task.ps1)"
ssh -o BatchMode=yes ryzen 'mkdir D:\kheira-ci\cu18' >/dev/null 2>&1 || true
scp -q -o BatchMode=yes capture.mjs ryzen:D:/kheira-ci/cu18/capture.mjs >/dev/null 2>&1
scp -q -o BatchMode=yes /tmp/cu18-cases.txt ryzen:D:/kheira-ci/cu18/cases.txt >/dev/null 2>&1
ssh -o BatchMode=yes ryzen "powershell -NoProfile -EncodedCommand $(iconv -t UTF-16LE <<<"$ps" | base64 -w0)" 2>&1 | grep -v '^\*\*' | tr -d '\r'
