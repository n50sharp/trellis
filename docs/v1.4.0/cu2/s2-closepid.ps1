# Cleanup for the leftovers the orchestrator named (pids passed in). Session 1. Graceful first: WindowPattern.Close on
# every visible top-level window of the pid, answer a save prompt with "Don't save"/"No"/"Discard"; only if the process
# is still alive after that does it Stop-Process (the orchestrator allowed force for apps that refuse).
param([string]$Log,[string]$Pids)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
function L([string]$m){ "$(Get-Date -Format 'HH:mm:ss.fff') $m" | Add-Content -Path $Log }
$UA=[System.Windows.Automation.AutomationElement]; $TS=[System.Windows.Automation.TreeScope]
function Wins([int]$p){ $UA::RootElement.FindAll($TS::Children,[System.Windows.Automation.PropertyCondition]::new($UA::ProcessIdProperty,$p)) }
function Answer([int]$p){ foreach($w in (Wins $p)){ foreach($n in "Don't save","Don't Save","No","Discard"){ $b=$w.FindFirst($TS::Descendants,[System.Windows.Automation.AndCondition]::new([System.Windows.Automation.PropertyCondition]::new($UA::NameProperty,$n),[System.Windows.Automation.PropertyCondition]::new($UA::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))); if($b){ try{ ($b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)).Invoke(); L "pid ${p}: pressed '$n'"; Start-Sleep -Milliseconds 800; return }catch{} } } } }
foreach($p in ($Pids -split ',' | % { [int]$_ })){
  $pr=Get-Process -Id $p -ErrorAction SilentlyContinue; if(-not $pr){ L "pid ${p}: already gone"; continue }
  foreach($w in (Wins $p)){ try{ $c=$w.Current; (($w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern))).Close(); L "pid ${p} ($($pr.ProcessName)): Close sent to $($c.ClassName)" }catch{ L "pid ${p}: close failed on $($w.Current.ClassName): $($_.Exception.Message)" } }
  for($i=0;$i -lt 4;$i++){ Start-Sleep -Seconds 2; if(-not (Get-Process -Id $p -ErrorAction SilentlyContinue)){ break }; Answer $p }
  if(Get-Process -Id $p -ErrorAction SilentlyContinue){ $left=@(Wins $p | % { $_.Current.ClassName }) -join ','; L "pid ${p}: still running after graceful close (windows: $left); Stop-Process"; Stop-Process -Id $p -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
  L "pid ${p}: alive=$([bool](Get-Process -Id $p -ErrorAction SilentlyContinue))"
}
