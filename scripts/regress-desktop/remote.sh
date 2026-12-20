#!/bin/bash
# v1.4.0 cu12a desktop regression: the few ssh steps on the test machine (Ryzen only). It touches nothing but its own scratch
# folder (a name that starts with regress-desktop-) and, for uia, one regress-desktop-uia-* task and its two files (all removed again);
# installs nothing and never starts or stops a service.
#   remote.sh apps                  which of the regression apps are on the machine: "<app> yes|NOT INSTALLED" per line
#                                   (notepad calculator paint earth excel; run.sh picks the ones its --set needs; read only)
#   remote.sh mkscratch <dir>       make the scratch folder
#   remote.sh put <file> <dir>      copy one local file into the scratch folder
#   remote.sh exists <path>         "yes" or "no" (read only)
#   remote.sh rmscratch <dir>       remove the scratch folder (only a regress-desktop-* folder)
#   remote.sh uia read|blank <pid> [title]
#                                   the app's own window, in the owner's session (a one-off /IT scheduled task, docs/spikes/r75-uia-spike.md; a
#                                   shell over ssh sees an empty desktop). read: "ok", then lines: window "<title>", text "<value>" of an Edit or
#                                   Document, Calculator's "Display is N", pane "<name>", then picture sha256:<16 hex> (a UI Automation read, no
#                                   mouse and no keys). blank: empties Notepad (ValuePattern) and clears Calculator (Clear buttons), then "ok"
#                                   and "blank ok". Any failure: a STOP line, exit 1. Only a number is a pid.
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

# the script the owner's session runs (pid, mode and title are put in by uia_script below; the title only ever holds [A-Za-z0-9 ._*()-])
UIA_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
  $AE = [System.Windows.Automation.AutomationElement]
  $root = $AE::RootElement
  $win = $null
  $c = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, [int]__PID__)
  $ws = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $c)
  if ($ws.Count -gt 0) { $win = $ws[0] }
  if (-not $win -and '__TITLE__' -ne '') {
    foreach ($x in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) { if ($x.Current.Name -eq '__TITLE__') { $win = $x; break } }
  }
  if (-not $win) { throw 'no window of that program is on the owner desktop' }
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $items = @($all | Select-Object -First 400)
  function TextOf($e) {
    $p = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$p)) { return $p.DocumentRange.GetText(-1) }
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { return $p.Current.Value }
    return $null
  }
  if ('__MODE__' -eq 'blank') {
    $done = $false
    foreach ($e in $items) {
      $t = $e.Current.ControlType.ProgrammaticName
      if ($t -eq 'ControlType.Document' -or $t -eq 'ControlType.Edit') {
        $v = $null
        if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$v)) { $v.SetValue(''); $done = $true; break }
      }
    }
    foreach ($e in $items) {
      $id = $e.Current.AutomationId
      if ($id -eq 'clearButton' -or $id -eq 'ClearMemoryButton') {
        $iv = $null
        if ($e.Current.IsEnabled -and $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$iv)) { $iv.Invoke(); $done = $true }
      }
    }
    if ('__APP__' -eq 'blank' -and -not $done) { throw 'the text area takes no value (no ValuePattern), so it cannot be emptied' }
    'blank ok'
  } else {
    'window "' + $win.Current.Name + '"'
    foreach ($e in $items) {
      $t = $e.Current.ControlType.ProgrammaticName
      if ($t -eq 'ControlType.Document' -or $t -eq 'ControlType.Edit') {
        $v = TextOf $e
        if ($v) { 'text "' + (($v -replace "`r?`n", ' | ').Trim()) + '"' }
      } elseif ($e.Current.AutomationId -eq 'CalculatorResults') {
        $e.Current.Name
      } elseif ($t -eq 'ControlType.Pane' -and $e.Current.Name) {
        'pane "' + $e.Current.Name + '"'
      }
    }
    try {
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class RdPw { [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RdRect r); public struct RdRect { public int L, T, R, B; } }'
      $h = [IntPtr]$win.Current.NativeWindowHandle
      $r = New-Object RdPw+RdRect
      [void][RdPw]::GetWindowRect($h, [ref]$r)
      $bmp = New-Object System.Drawing.Bitmap(($r.R - $r.L), ($r.B - $r.T))
      $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc()
      [void][RdPw]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
      $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
      $hash = [System.Security.Cryptography.SHA256]::Create().ComputeHash($ms.ToArray())
      'picture sha256:' + (($hash | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 16)
    } catch { }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
PS
)

case "${1:-}" in
  apps)
    ps_run <<'PS'
# notepad, calculator, paint: the desktop set (a command or a Store package). earth, excel: the apps set (a program file; neither is on PATH).
$apps = [ordered]@{ notepad = 'notepad.exe'; calculator = 'calc.exe'; paint = 'mspaint.exe'; earth = 'googleearth.exe'; excel = 'EXCEL.EXE' }
$files = @{
  earth = @('C:\Program Files\Google\Google Earth Pro\client\googleearth.exe')
  excel = @('C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE', 'C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE')
}
foreach ($k in $apps.Keys) {
  $found = [bool](Get-Command $apps[$k] -ErrorAction SilentlyContinue)
  if (-not $found -and $files.ContainsKey($k)) {
    foreach ($f in $files[$k]) { if (Test-Path -LiteralPath $f) { $found = $true } }
    if (-not $found) { $found = Test-Path -LiteralPath ("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + $apps[$k]) }
  } elseif (-not $found) {
    $found = [bool](Get-AppxPackage -Name "*$k*" -ErrorAction SilentlyContinue)
  }
  if ($found) { "$k yes" } else { "$k NOT INSTALLED" }
}
PS
    ;;
  uia)
    MODE=${2:-} PID=${3:-} TITLE=${4:-}
    case "$MODE" in read|blank) ;; *) echo "STOP: uia mode must be read or blank, not '$MODE'"; exit 2 ;; esac
    case "$PID" in ''|*[!0-9]*) echo "STOP: uia needs a number as the program id, not '$PID'"; exit 2 ;; esac
    TITLE=$(printf '%s' "$TITLE" | tr -cd 'A-Za-z0-9 ._*()-')
    # blank must really empty the Notepad text area, so it fails when the window has no ValuePattern; a Calculator or other window may do nothing
    APPKIND=other; case "$TITLE" in *Notepad*) APPKIND=blank ;; esac
    ID="regress-desktop-uia-$(date +%s)-$$"
    LOCAL=$(mktemp); trap 'rm -f "$LOCAL"' EXIT
    printf '%s\n' "$UIA_PS" | sed -e "s/__PID__/$PID/g" -e "s/__MODE__/$MODE/g" -e "s/__TITLE__/$TITLE/g" -e "s/__APP__/$APPKIND/g" >"$LOCAL"
    scp -q -o BatchMode=yes "$LOCAL" "$TARGET:C:/Users/Public/$ID.ps1" || { echo "STOP: could not copy the script to $HOST"; exit 1; }
    OUT=$(ps_run <<PS
\$id = '$ID'; \$ps1 = "C:\Users\Public\\\$id.ps1"; \$txt = "C:\Users\Public\\\$id.txt"
\$u = if (\$env:TRELLIS_UIA_USER) { \$env:TRELLIS_UIA_USER } else { \$env:USERNAME }
\$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c powershell -NoProfile -ExecutionPolicy Bypass -File \$ps1 > \$txt 2>&1"
\$p = New-ScheduledTaskPrincipal -UserId \$u -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName \$id -Action \$a -Principal \$p | Out-Null
Start-ScheduledTask -TaskName \$id
for (\$i = 0; \$i -lt 60; \$i++) { Start-Sleep -Seconds 1; if ((Test-Path \$txt) -and (Get-ScheduledTask -TaskName \$id).State -eq 'Ready') { break } }  # the task starts about 1.5 s after the call: wait for its file
if (Test-Path \$txt) { Get-Content -LiteralPath \$txt }
Unregister-ScheduledTask -TaskName \$id -Confirm:\$false -ErrorAction SilentlyContinue
Remove-Item -LiteralPath \$ps1, \$txt -Force -ErrorAction SilentlyContinue
PS
)
    if printf '%s\n' "$OUT" | grep -qx '__ok'; then echo ok; printf '%s\n' "$OUT" | grep -vx '__ok'
    else echo "STOP: uia $MODE on program $PID did not work: $(printf '%s' "$OUT" | grep '^__fail' | head -1 | sed 's/^__fail //')"; exit 1; fi
    ;;
  mkscratch) scratch_ok "$2"; ps_run <<<"New-Item -ItemType Directory -Force -Path '$2' | Out-Null; 'made'" ;;
  put) scratch_ok "$3"; scp -q -o BatchMode=yes "$2" "$TARGET:$(printf '%s' "$3" | tr '\\' '/')/" && echo put ;;
  exists) case "$2" in *\'*) echo "STOP: bad path"; exit 2 ;; esac
    ps_run <<<"if (Test-Path -LiteralPath '$2') { 'yes' } else { 'no' }" ;;
  rmscratch) scratch_ok "$2"; ps_run <<<"Remove-Item -LiteralPath '$2' -Recurse -Force -ErrorAction SilentlyContinue; 'removed'" ;;
  *) echo "usage: remote.sh apps|mkscratch|put|exists|rmscratch|uia ..." >&2; exit 2 ;;
esac
