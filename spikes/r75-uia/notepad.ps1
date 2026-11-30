# Notepad: snapshot, record events, replay one op. Run in session 1 (see run-in-session1.ps1).
# SAFETY: Windows 11 Notepad restores the owner's saved tabs (including unsaved drafts) on every launch.
# So this script only ever touches a tab it created itself, and aborts before any edit if it cannot prove that.
param([string]$Out = 'C:\Users\ngomc\r75-uia\out')
. "$PSScriptRoot\uia-lib.ps1"
New-Item -ItemType Directory -Force $Out | Out-Null
$A = [System.Windows.Automation.AutomationElement]; $TS = [System.Windows.Automation.TreeScope]
function RtId($e) { ($e.GetRuntimeId() -join '.') }
function Tabs($win) { $win.FindAll($TS::Descendants, [System.Windows.Automation.PropertyCondition]::new($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)) }
Add-Type -AssemblyName System.Windows.Forms
$win = $null
try {
"session: $((Get-Process -Id $PID).SessionId)"
$beforeH = @(Get-TopWindows | ? { $_.Current.Name -like '*Notepad*' } | % { $_.Current.NativeWindowHandle })
"notepad windows already open: $($beforeH.Count)"
Start-Process notepad.exe
$win = Wait-Window { Find-Window -NameLike '*Notepad*' -ExcludeHandles $beforeH } 20
if (-not $win) { 'FAIL: no new Notepad window'; return }
"window: cls=$($win.Current.ClassName) hwnd=$($win.Current.NativeWindowHandle) pid=$($win.Current.ProcessId)"
Start-Sleep 2

# --- 1. snapshot (rung 2). Tab names are redacted: they are the owner's file names.
$sw = [Diagnostics.Stopwatch]::StartNew()
$snap = Get-UiaSnapshot $win 12 500 -Redact
"snapshot: $($snap.Count) nodes in $($sw.ElapsedMilliseconds) ms"
$snap | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Out 'notepad-tree.json')
$snap | ? { $_.type -notmatch 'TabItem' -and ($_.type -match 'Button|MenuItem|Document|Edit|MenuBar|Tab|Window|StatusBar' ) } | % { "  $($_.ref) d$($_.depth) $($_.type) name='$($_.name)' id='$($_.id)' cls=$($_.cls) patterns=$($_.patterns)" }

# --- 2. make our own tab
$pre = @{}; foreach ($t in (Tabs $win)) { $pre[(RtId $t)] = 1 }
"pre-existing tabs: $($pre.Count)"
$add = $null
foreach ($b in $win.FindAll($TS::Descendants, [System.Windows.Automation.PropertyCondition]::new($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))) { if ($b.Current.Name -match 'New tab|Add.*tab') { $add = $b; break } }
if (-not $add) { 'ABORT: no add-tab button; nothing was edited'; return }
"add-tab button: name='$($add.Current.Name)' id='$($add.Current.AutomationId)'"
$rec = New-Object UiaRecorder; $rec.Start($win)
$add.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
Start-Sleep -Milliseconds 900
$mine = $null; foreach ($t in (Tabs $win)) { if (-not $pre.ContainsKey((RtId $t))) { $mine = $t } }
if (-not $mine) { 'ABORT: new tab not found; nothing was edited'; $rec.Stop(); return }
$sel = $mine.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
$doc = Find-ByType $win 'Document'
$cur = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
"my tab: selected=$sel textLength=$($cur.Length) patterns(Document)=$(Get-Patterns $doc)"
if (-not $sel -or $cur.Length -ne 0) { 'ABORT: new tab is not an empty selected tab; nothing was edited'; $rec.Stop(); return }

# --- 3. record: drive our tab by programmatic Value, by real keystrokes, and by menu Invoke
try { $doc.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('hello from UIA'); 'ValuePattern.SetValue: ok' } catch { "ValuePattern.SetValue: $($_.Exception.Message.Split("`n")[0])" }
Start-Sleep -Milliseconds 600
$doc.SetFocus(); Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait(' typed')
Start-Sleep -Milliseconds 800
$fileMenu = Find-Step $win @{ type = 'MenuItem'; name = 'File' }
if ($fileMenu) { try { $fileMenu.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { try { $fileMenu.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand() } catch { "File menu: $($_.Exception.Message.Split("`n")[0])" } }; Start-Sleep -Milliseconds 700; [System.Windows.Forms.SendKeys]::SendWait('{ESC}') } else { 'File menu item not found' }
Start-Sleep -Milliseconds 500
$events = Dump-Recorder $rec; $rec.Stop()
"recorded events: $($events.Count)"
$events | ? { $_ -notmatch 'prop:NameProperty\s+(TabItem|Text|Window)\|' } | % { $_ -replace '(TabItem\|[^|]*\|)[^|]*','$1<redacted>' } | Set-Content (Join-Path $Out 'notepad-events.txt')
$events | ? { $_ -notmatch 'prop:NameProperty\s+(TabItem|Text|Window)\|' } | Select -First 30 | % { "  " + ($_ -replace '(TabItem\|[^|]*\|)[^|]*','$1<redacted>') }
"event counts by kind: " + (($events | % { $p = $_ -split "`t"; if ($p[1] -like 'prop:*') { $p[1] + ':' + ($p[2] -split '\|')[0] } else { $p[1] } } | Group-Object | % { "$($_.Name)=$($_.Count)" }) -join ' ')
"text after record: '" + $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1) + "'"

# --- 4. replay one op, stored as data
$op = Get-Content "$PSScriptRoot\ops\notepad.set_and_read_text.json" -Raw | ConvertFrom-Json
$sw.Restart()
$res = Invoke-UiaOp $win $op @{ text = 'replayed op 42' }
"replay result (readtext): '$res'  in $($sw.ElapsedMilliseconds) ms"
"replay verdict: " + $(if ($res -like '*replayed op 42*') { 'PASS' } else { 'FAIL' })

# --- 5. clean up: close only our tab (the Close Tab button exists only inside the selected tab), answer "Don't save"
$doc = Find-ByType $win 'Document'
$curText = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
if ($curText -eq 'replayed op 42') {
  # The Close Tab button is only in the UIA tree while the pointer hovers the tab, so use Ctrl+W (focus is in our verified tab's Document).
  $doc.SetFocus(); Start-Sleep -Milliseconds 300; [System.Windows.Forms.SendKeys]::SendWait('^w'); Start-Sleep -Milliseconds 900
  $dont = $null; foreach ($w in (Get-TopWindows)) { $b = Find-Step $w @{ type = 'Button'; name = "Don't save" }; if ($b) { $dont = $b; break } }
  if ($dont) { $dont.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); "dismissed save prompt via Invoke on Don't save" } else { 'no save prompt shown' }
  Start-Sleep -Milliseconds 800
} else { 'selected tab is not mine; leaving it alone' }
"tabs now: $(@(Tabs $win).Count) (was $($pre.Count))"
} catch { "ERROR: $_`n$($_.ScriptStackTrace)" } finally {
  if ($win) { Close-Window $win; Start-Sleep 1; "window closed gracefully: " + (-not (Get-TopWindows | ? { $_.Current.NativeWindowHandle -eq $win.Current.NativeWindowHandle })) }
}
