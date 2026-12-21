#!/bin/bash
# v1.4.0 cu12a/cu21 desktop regression: the few ssh steps on the test machine (Ryzen only). It touches nothing but its own scratch
# folder (a name that starts with regress-desktop-), one regress-desktop-ui-* task and its two files per window step (all removed again),
# the windows this run opened, and, for forceclose, the five test apps; it installs nothing and never starts or stops a service.
#   remote.sh apps                  can open-app start each regression app: "<app> yes", "<app> NOT INSTALLED" or
#                                   "<app> NOT FOUND BY OPEN-APP: <exe>" per line (notepad calculator paint earth excel; read only)
#   remote.sh forceclose [app...]   end these apps by program name, all five without a name (owner, 21 Dec 2026: before any run). Unsaved text is
#                                   discarded, never saved. Prints "was open: ..." and "now open: none"; exit 1 and "STILL OPEN: ..." if one stays
#   remote.sh mkscratch <dir>       make the scratch folder
#   remote.sh put <file> <dir>      copy one local file into the scratch folder
#   remote.sh exists <path>         "yes" or "no" (read only)
#   remote.sh rmscratch <dir>       remove the scratch folder (only a regress-desktop-* folder)
# The next three run in the owner's session (a one-off /IT scheduled task, docs/spikes/r75-uia-spike.md; a shell over ssh sees an empty
# desktop) with UI Automation: no mouse, no keys. They print "ok" and then their lines; any failure is a STOP line and exit 1.
#   remote.sh windows               the five apps' windows: W handle=<n> pid=<n> proc=<name> class=<class> title=[<title>] (read only)
#   remote.sh close <handle> <pid>  Close() on ONE window, only if REGRESS_OPENED (driver.py's opened.json) says this run opened it. Says:
#                                   closed | gone (it was not there) | running "<program>" (window gone, program not) |
#                                   save "<title>" (it asks to save: nothing is pressed, nothing is saved) | open "<title>"
#   remote.sh uia read|blank <pid> <handle>
#                                   read: window "<title>", text "<value>" of an Edit or Document, Calculator's "Display is N",
#                                   pane "<name>", then picture sha256:<16 hex>. blank: empties Notepad (ValuePattern) and clears
#                                   Calculator (Clear buttons), then "blank ok".
# Env: REGRESS_SSH_HOST (default ryzen; effibit01 is refused), REGRESS_SSH_USER (optional), REGRESS_OPENED (for close).
set -u
HOST=${REGRESS_SSH_HOST:-ryzen}
case "$HOST" in *effibit*) echo "STOP: remote.sh never connects to $HOST (Ryzen only)"; exit 2 ;; esac
TARGET=$HOST; [ -n "${REGRESS_SSH_USER:-}" ] && TARGET="$REGRESS_SSH_USER@$HOST"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 "$TARGET")

ps_run() {  # stdin: PowerShell text, sent as -EncodedCommand. What ssh itself says (its warnings) stays on stderr: it is no part of the answer
  local enc
  enc=$(iconv -f utf-8 -t utf-16le | base64 -w0)
  "${SSH[@]}" "powershell -NoProfile -NonInteractive -EncodedCommand $enc" 2> >(grep -v 'CLIXML\|<Objs\|^\*\* ' >&2) </dev/null | tr -d '\r' | grep .
}

scratch_ok() {
  case "$1" in *\\regress-desktop-*) ;; *) echo "STOP: $1 is not a regress-desktop-* scratch folder"; exit 2 ;; esac
  case "$1" in *..*|*\'*) echo "STOP: bad scratch path $1"; exit 2 ;; esac
}

is_number() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; }

in_session() {  # $1 = what it is, for the STOP line; stdin: PowerShell that ends with __ok or "__fail <why>". Runs it in the owner's session.
  local what=$1 id tmp out
  id="regress-desktop-ui-$(date +%s)-$$"
  tmp=$(mktemp); cat >"$tmp"
  scp -q -o BatchMode=yes "$tmp" "$TARGET:C:/Users/Public/$id.ps1" || { rm -f "$tmp"; echo "STOP: could not copy the script to $HOST"; return 1; }
  rm -f "$tmp"
  out=$(ps_run <<PS
\$id = '$id'; \$ps1 = "C:\Users\Public\\\$id.ps1"; \$txt = "C:\Users\Public\\\$id.txt"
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
  if printf '%s\n' "$out" | grep -qx '__ok'; then echo ok; printf '%s\n' "$out" | grep -vx '__ok' || true
  else echo "STOP: $what did not work: $(printf '%s' "$out" | grep '^__fail' | head -1 | sed 's/^__fail //')"; return 1; fi
}

# the five apps' windows; Calculator is shown by a Windows program that shows every Store app, so its title tells it
WINDOWS_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $AE = [System.Windows.Automation.AutomationElement]
  foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    try {
      $c = $w.Current; $name = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName
      if ($name -in 'Notepad', 'EXCEL', 'googleearth', 'mspaint' -or ($name -eq 'ApplicationFrameHost' -and $c.Name -eq 'Calculator')) {
        'W handle=' + $c.NativeWindowHandle + ' pid=' + $c.ProcessId + ' proc=' + $name + ' class=' + $c.ClassName + ' title=[' + ($c.Name -replace '[\r\n]+', ' ') + ']'
      }
    } catch { }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
PS
)

# one window, by handle AND program id. Notepad's Close() may close one tab only, so Notepad gets a second one; a save question ends it at once
CLOSE_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $AE = [System.Windows.Automation.AutomationElement]
  $kids = [System.Windows.Automation.TreeScope]::Children
  $byPid = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, [int]__PID__)
  $byHandle = New-Object System.Windows.Automation.PropertyCondition($AE::NativeWindowHandleProperty, [int]__HANDLE__)
  $one = New-Object System.Windows.Automation.AndCondition($byPid, $byHandle)
  $no = foreach ($q in [char]0x27, [char]0x2019) {
    New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, "Don${q}t save", [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  }
  $dontSave = New-Object System.Windows.Automation.OrCondition($no[0], $no[1])
  function Asks($w) { try { [bool]$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $dontSave) } catch { $false } }
  $w = $AE::RootElement.FindFirst($kids, $one)
  if (-not $w) { 'gone' } else {
    $title = $w.Current.Name; $prog = (Get-Process -Id __PID__).ProcessName; $asks = $false; $why = ''
    $rounds = if ($prog -eq 'Notepad') { 2 } else { 1 }
    for ($r = 0; $r -lt $rounds -and $w -and -not $asks; $r++) {
      try { $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close() } catch { $why = ' ' + $_.Exception.Message }
      for ($i = 0; $i -lt 8 -and $w -and -not $asks; $i++) { Start-Sleep -Milliseconds 500; $w = $AE::RootElement.FindFirst($kids, $one); if ($w) { $asks = Asks $w } }
    }
    if ($asks) { 'save "' + $title + '"' }
    elseif ($w) { 'open "' + $title + '"' + $why }
    else {
      # a program of one copy (Excel, Google Earth) must be gone before it is opened again, or the next open makes no new window
      $still = $prog -ne 'ApplicationFrameHost' -and -not $AE::RootElement.FindFirst($kids, $byPid)
      for ($i = 0; $i -lt 20 -and $still; $i++) { $still = [bool](Get-Process -Id __PID__ -ErrorAction SilentlyContinue); if ($still) { Start-Sleep -Milliseconds 500 } }
      if ($still) { 'running "' + $prog + '"' } else { 'closed' }
    }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
PS
)

# the window's own text, or emptied
UIA_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
  $AE = [System.Windows.Automation.AutomationElement]
  $byPid = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, [int]__PID__)
  $byHandle = New-Object System.Windows.Automation.PropertyCondition($AE::NativeWindowHandleProperty, [int]__HANDLE__)
  $win = $AE::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, (New-Object System.Windows.Automation.AndCondition($byPid, $byHandle)))
  if (-not $win) { throw 'that window is not on the owner desktop' }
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
    # Notepad must really be emptied; a Calculator with nothing to clear is fine
    if ((Get-Process -Id __PID__).ProcessName -eq 'Notepad' -and -not $done) { throw 'the text area takes no value (no ValuePattern), so it cannot be emptied' }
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
# notepad, calculator, paint: built-ins, which open-app starts from System32 or the Windows folder and nowhere else (uia-helper.ps1 LaunchApp),
# so a copy found elsewhere (Paint is a Store app on Windows 11) is installed but not startable. earth, excel: found through the Start menu.
$builtin = [ordered]@{ notepad = 'notepad.exe'; calculator = 'calc.exe'; paint = 'mspaint.exe' }
foreach ($k in $builtin.Keys) {
  $exe = $builtin[$k]
  if ((Test-Path -LiteralPath (Join-Path (Join-Path $env:SystemRoot 'System32') $exe)) -or (Test-Path -LiteralPath (Join-Path $env:SystemRoot $exe))) { "$k yes" }
  elseif ((Get-Command $exe -ErrorAction SilentlyContinue) -or (Get-AppxPackage -Name "*$k*" -ErrorAction SilentlyContinue)) { "$k NOT FOUND BY OPEN-APP: $exe" }
  else { "$k NOT INSTALLED" }
}
$apps = [ordered]@{ earth = 'googleearth.exe'; excel = 'EXCEL.EXE' }
$files = @{
  earth = @('C:\Program Files\Google\Google Earth Pro\client\googleearth.exe')
  excel = @('C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE', 'C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE')
}
foreach ($k in $apps.Keys) {
  $found = [bool](Get-Command $apps[$k] -ErrorAction SilentlyContinue)
  foreach ($f in $files[$k]) { if (Test-Path -LiteralPath $f) { $found = $true } }
  if (-not $found) { $found = Test-Path -LiteralPath ("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + $apps[$k]) }
  if ($found) { "$k yes" } else { "$k NOT INSTALLED" }
}
PS
    ;;
  forceclose)
    shift; [ $# -gt 0 ] || set -- notepad calculator excel earth paint
    NAMES=""
    for A in "$@"; do
      case "$A" in
        notepad) N="'notepad'" ;; calculator) N="'CalculatorApp','Calculator'" ;; excel) N="'EXCEL'" ;;
        earth) N="'googleearth'" ;; paint) N="'mspaint','PaintApp'" ;;
        *) echo "STOP: forceclose knows notepad, calculator, excel, earth and paint, not '$A'"; exit 2 ;;
      esac
      NAMES="${NAMES:+$NAMES,}$N"
    done
    OUT=$(ps_run <<PS
\$n = @($NAMES)
\$b = @(Get-Process -Name \$n -ErrorAction SilentlyContinue)
if (\$b) { 'was open: ' + ((\$b | ForEach-Object { \$_.Name + '(' + \$_.Id + ')' }) -join ', ') } else { 'was open: none' }
Stop-Process -Name \$n -Force -ErrorAction SilentlyContinue
for (\$i = 0; \$i -lt 20; \$i++) { Start-Sleep -Milliseconds 500; \$a = @(Get-Process -Name \$n -ErrorAction SilentlyContinue); if (-not \$a) { break } }
if (\$a) { 'STILL OPEN: ' + ((\$a | ForEach-Object { \$_.Name }) -join ', ') } else { 'now open: none' }
PS
)
    printf '%s\n' "$OUT" | grep -E '^(was open|now open|STILL OPEN):' || echo "STOP: the force-close on $HOST gave no answer"
    printf '%s\n' "$OUT" | grep -qx 'now open: none' || exit 1
    ;;
  windows) printf '%s\n' "$WINDOWS_PS" | in_session "the window list"; exit $? ;;
  close)
    WH=${2:-} PID=${3:-}
    is_number "$WH" && is_number "$PID" || { echo "STOP: close needs the window handle and the program id as numbers, not '$WH' '$PID'"; exit 2; }
    python3 -I -c 'import json, sys
sys.exit(0 if any((w["handle"], w["pid"]) == (int(sys.argv[2]), int(sys.argv[3])) for w in json.load(open(sys.argv[1], encoding="utf-8"))) else 1)' \
      "${REGRESS_OPENED:-}" "$WH" "$PID" 2>/dev/null || { echo "STOP: window $WH of program $PID is one this run did not open (REGRESS_OPENED), so it is not closed"; exit 2; }
    printf '%s\n' "$CLOSE_PS" | sed -e "s/__PID__/$PID/g" -e "s/__HANDLE__/$WH/g" | in_session "closing window $WH"; exit $?
    ;;
  uia)
    MODE=${2:-} PID=${3:-} WH=${4:-}
    case "$MODE" in read|blank) ;; *) echo "STOP: uia mode must be read or blank, not '$MODE'"; exit 2 ;; esac
    is_number "$PID" || { echo "STOP: uia needs a number as the program id, not '$PID'"; exit 2; }
    is_number "$WH" || { echo "STOP: uia needs a number as the window handle, not '$WH'"; exit 2; }
    printf '%s\n' "$UIA_PS" | sed -e "s/__PID__/$PID/g" -e "s/__HANDLE__/$WH/g" -e "s/__MODE__/$MODE/g" | in_session "uia $MODE on program $PID"; exit $?
    ;;
  mkscratch) scratch_ok "$2"; ps_run <<<"New-Item -ItemType Directory -Force -Path '$2' | Out-Null; 'made'" ;;
  put) scratch_ok "$3"; scp -q -o BatchMode=yes "$2" "$TARGET:$(printf '%s' "$3" | tr '\\' '/')/" && echo put ;;
  exists) case "$2" in *\'*) echo "STOP: bad path"; exit 2 ;; esac
    ps_run <<<"if (Test-Path -LiteralPath '$2') { 'yes' } else { 'no' }" ;;
  rmscratch) scratch_ok "$2"; ps_run <<<"Remove-Item -LiteralPath '$2' -Recurse -Force -ErrorAction SilentlyContinue; 'removed'" ;;
  *) echo "usage: remote.sh apps|forceclose|mkscratch|put|exists|rmscratch|windows|close|uia ..." >&2; exit 2 ;;
esac
