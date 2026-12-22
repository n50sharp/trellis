#!/bin/bash
# live.sh <helper.ps1> <notepad|paint|form<winforms|wpf>-<front|behind>|letters|list|tabclean> : one part of the cu45 live proof, on Ryzen only,
# in the owner's session by a one-off scheduled task (cu28/tools/osrun.sh). live.sh clean : removes the proof folder.
set -eu
T=$(dirname "$(readlink -f "$0")"); O=$T/../../cu28/tools
if [ "$1" = clean ]; then "$O/ps.sh" <<<"Remove-Item -LiteralPath 'C:\Users\Public\cu45-proof' -Recurse -Force; 'left: ' + (Test-Path 'C:\Users\Public\cu45-proof')"; exit; fi
"$O/ps.sh" <<<"New-Item -ItemType Directory -Force -Path 'C:\Users\Public\cu45-proof' | Out-Null; 'folder ready'"
scp -q -o BatchMode=yes "$1" "ryzen:C:/Users/Public/cu45-proof/uia-helper.ps1" 2>/dev/null
scp -q -o BatchMode=yes "$T/form.ps1" "ryzen:C:/Users/Public/cu45-proof/form.ps1" 2>/dev/null
S=$(mktemp --suffix .ps1); trap 'rm -f "$S"' EXIT
sed -e "s/__PART__/$2/" "$T/live.ps1" >"$S"
"$O/osrun.sh" "$S"
