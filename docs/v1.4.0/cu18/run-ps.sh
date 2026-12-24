#!/bin/bash
# runs a .ps1 on Ryzen over ssh as the ssh user (Windows account winuser), read only. Usage: run-ps.sh file.ps1
set -eu
ps="$(cat "$1")"
ssh -o BatchMode=yes ryzen "powershell -NoProfile -EncodedCommand $(iconv -t UTF-16LE <<<"$ps" | base64 -w0)" 2>/dev/null | tr -d '\r'
