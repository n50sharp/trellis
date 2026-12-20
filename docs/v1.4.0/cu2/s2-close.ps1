# Close only what this spike opened. Notepad: our tab only (File > Close tab, then Don't save). Calculator/Earth: window
# Close. Excel: our workbook closed without saving, then our Excel instance quits. Never kills a process.
param([string]$Log,[string]$App='all')
$script:LogPath=$Log; . (Join-Path $PSScriptRoot 's2-common.ps1')
$st=St-Load
function Click-Named($root,[string]$name){ $b=$root.FindFirst($TS::Descendants,[System.Windows.Automation.PropertyCondition]::new($UA::NameProperty,$name)); if($b){ $ip=Pat $b ([System.Windows.Automation.InvokePattern]::Pattern); if($ip){ $ip.Invoke(); return $true } }; $false }
foreach($a in @(if($App -eq 'all'){'notepad','calc','earth','excel'}else{$App})){
  $w=Find-Own $a $st; if(-not $w){ L "close ${a}: no own window"; continue }
  $top=[IntPtr][int64]$w.Current.NativeWindowHandle
  switch($a){
    'notepad' {
      $tab=$null; foreach($t in (By-Type $w $CT::TabItem)){ if($t.Current.Name -like 'cu2-np*'){ $tab=$t } }
      if($tab){ (Pat $tab ([System.Windows.Automation.SelectionItemPattern]::Pattern)).Select(); Start-Sleep -Milliseconds 400 }
      $file=By-NameType $w 'File' $CT::MenuItem
      if($file){ (Pat $file ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)).Expand(); Start-Sleep -Milliseconds 600
        $ok=Click-Named $UA::RootElement 'Close tab'; L "notepad: File > Close tab invoked=$ok"; Start-Sleep -Milliseconds 900
        $ds=Click-Named $UA::RootElement "Don't save"; L "notepad: Don't save invoked=$ds"; Start-Sleep -Milliseconds 700 }
      $left=0; foreach($t in (By-Type $UA::RootElement $CT::TabItem)){ try{ if($t.Current.Name -like 'cu2-np*'){ $left++ } }catch{} }
      L "notepad: cu2 tabs left=$left"
    }
    'excel' {
      $g=Xl-Grid $top; [void][Cu2N]::PostKey($g,0x1B,$false); Start-Sleep -Milliseconds 500; $xw=[Cu2Xl]::Window($g); if($xw){ $app=$xw.Application; $n=$app.Workbooks.Count; $xw.Parent.Close($false); L "excel: workbook closed without saving (workbooks before=$n)"; if($app.Workbooks.Count -eq 0){ $app.Quit(); L "excel: Quit sent" }; [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app); $xw=$null; $app=$null; [GC]::Collect() } else { L "excel: no object model" }
    }
    default { $wp=Pat $w ([System.Windows.Automation.WindowPattern]::Pattern); $wp.Close(); L "${a}: WindowPattern.Close sent" }
  }
}
Start-Sleep -Seconds 4
# Excel left open with no workbook: close that window only if its pid is the Excel this spike started
if($st.excel_pid -and ($App -in 'all','excel')){ foreach($w in (Top-Windows)){ try{ $c=$w.Current; if($c.ClassName -eq 'XLMAIN' -and $c.ProcessId -eq [int]$st.excel_pid){ (Pat $w ([System.Windows.Automation.WindowPattern]::Pattern)).Close(); L "excel: empty window of our pid $($c.ProcessId) closed (WindowPattern.Close)"; Start-Sleep -Seconds 3 } }catch{} } }
foreach($n in 'CalculatorApp','googleearth','excel'){ L "after close: $n processes=$(@(Get-Process $n -ErrorAction SilentlyContinue).Count)" }
