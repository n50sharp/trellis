#!/usr/bin/env bash
# priv-sys.sh <worktree> <pkg> : build <pkg> unit + privileged test exes for Windows and run both on Ryzen AS LocalSystem.
set -euo pipefail
WT=$1; P=$2; N=$(basename "$P")
K=$(mktemp -d); trap 'rm -rf $K' EXIT
GO_TAGS="$(bash "$WT/scripts/go-tags.sh")"
PRIV_TAGS="$(bash "$WT/scripts/go-tags.sh" privileged)"
cd "$WT/core"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -c -tags "${GO_TAGS}" -o "$K/unit.exe" "./$P/"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -c -tags "${PRIV_TAGS}" -o "$K/priv.exe" "./$P/"
[ -d "$P/testdata" ] && cp -r "$P/testdata" "$K/" || true
cat > "$K/run.cmd" <<'C'
@echo off
cd /d C:\ProgramData\trellis-test-sys
unit.exe -test.count=1 > unit.txt 2>&1
echo UNIT_EXIT %ERRORLEVEL% >> unit.txt
priv.exe -test.v -test.count=1 > priv.txt 2>&1
echo PRIV_EXIT %ERRORLEVEL% >> priv.txt
echo done > exit.txt
C
(cd "$K" && zip -qr kit.zip .)
cat > "$K/go.ps1" <<'S'
$d = "C:\ProgramData\trellis-test-sys"
Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
Expand-Archive -Force "$env:USERPROFILE\trellis-kit.zip" $d
schtasks /create /f /tn trellis-test-sys /ru SYSTEM /sc once /st 23:59 /tr "$d\run.cmd" | Out-Null
schtasks /run /tn trellis-test-sys | Out-Null
for ($i=0; $i -lt 400; $i++) { if (Test-Path "$d\exit.txt") { break }; Start-Sleep 1 }
"--- unit"; Get-Content "$d\unit.txt" | Select-Object -Last 15
"--- priv"; Get-Content "$d\priv.txt"
schtasks /delete /f /tn trellis-test-sys | Out-Null
Remove-Item -Recurse -Force $d
Remove-Item "$env:USERPROFILE\trellis-kit.zip"
$u = Get-LocalUser | Where-Object { $_.Name -like "trellis-test*" }
"LEFTOVER_USERS " + (($u | ForEach-Object { $_.Name }) -join ",")
S
scp -q "$K/kit.zip" ryzen:trellis-kit.zip
scp -q "$K/go.ps1" ryzen:trellis-go.ps1
timeout 600 ssh ryzen "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\ngomc\\trellis-go.ps1" 2>&1 \
  | grep -v -E "post-quantum|store now|server may need|^\*\*" | tr -d '\r' | grep -vE '^\s*$'
ssh ryzen "del %USERPROFILE%\\trellis-go.ps1" 2>/dev/null || true
