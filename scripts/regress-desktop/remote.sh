#!/bin/bash
# v1.4.0 cu12a desktop regression: the few ssh steps on the test machine (Ryzen only). It touches nothing but its own scratch
# folder (a name that starts with regress-desktop-), installs nothing and never starts or stops a service.
#   remote.sh apps                  which of the regression apps are on the machine: "<app> yes|NOT INSTALLED" per line
#   remote.sh mkscratch <dir>       make the scratch folder
#   remote.sh put <file> <dir>      copy one local file into the scratch folder
#   remote.sh exists <path>         "yes" or "no" (read only)
#   remote.sh rmscratch <dir>       remove the scratch folder (only a regress-desktop-* folder)
# Env: REGRESS_SSH_HOST (default ryzen; effibit01 is refused), REGRESS_SSH_USER (optional).
set -u
HOST=${REGRESS_SSH_HOST:-ryzen}
case "$HOST" in *effibit*) echo "STOP: remote.sh never connects to $HOST (Ryzen only)"; exit 2 ;; esac
TARGET=$HOST; [ -n "${REGRESS_SSH_USER:-}" ] && TARGET="$REGRESS_SSH_USER@$HOST"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 "$TARGET")

ps_run() {  # stdin: PowerShell text, sent as -EncodedCommand
  local enc
  enc=$(iconv -f utf-8 -t utf-16le | base64 -w0)
  "${SSH[@]}" "powershell -NoProfile -NonInteractive -EncodedCommand $enc" 2>&1 </dev/null | tr -d '\r' | grep -v "CLIXML\|<Objs"
}

scratch_ok() {
  case "$1" in *\\regress-desktop-*) ;; *) echo "STOP: $1 is not a regress-desktop-* scratch folder"; exit 2 ;; esac
  case "$1" in *..*|*\'*) echo "STOP: bad scratch path $1"; exit 2 ;; esac
}

case "${1:-}" in
  apps)
    ps_run <<'PS'
$apps = [ordered]@{ notepad = 'notepad.exe'; calculator = 'calc.exe'; paint = 'mspaint.exe' }
foreach ($k in $apps.Keys) {
  $found = (Get-Command $apps[$k] -ErrorAction SilentlyContinue) -or (Get-AppxPackage -Name "*$k*" -ErrorAction SilentlyContinue)
  if ($found) { "$k yes" } else { "$k NOT INSTALLED" }
}
PS
    ;;
  mkscratch) scratch_ok "$2"; ps_run <<<"New-Item -ItemType Directory -Force -Path '$2' | Out-Null; 'made'" ;;
  put) scratch_ok "$3"; scp -q -o BatchMode=yes "$2" "$TARGET:$(printf '%s' "$3" | tr '\\' '/')/" && echo put ;;
  exists) case "$2" in *\'*) echo "STOP: bad path"; exit 2 ;; esac
    ps_run <<<"if (Test-Path -LiteralPath '$2') { 'yes' } else { 'no' }" ;;
  rmscratch) scratch_ok "$2"; ps_run <<<"Remove-Item -LiteralPath '$2' -Recurse -Force -ErrorAction SilentlyContinue; 'removed'" ;;
  *) echo "usage: remote.sh apps|mkscratch|put|exists|rmscratch ..." >&2; exit 2 ;;
esac
