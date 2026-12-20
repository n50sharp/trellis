$sc='C:\Users\<owner-user>\cu1-scratch'; New-Item -ItemType Directory -Force $sc | Out-Null
Get-ChildItem C:\ProgramData\Trellis\core -Filter 'ledger.db*' | % { "$($_.Name) $([int]($_.Length/1MB)) MB $($_.LastWriteTime.ToString('o'))" }
foreach ($n in 'ledger.db','ledger.db-wal','ledger.db-shm') {
  $src="C:\ProgramData\Trellis\core\$n"; if (-not (Test-Path $src)) { continue }
  $in=[IO.File]::Open($src,'Open','Read','ReadWrite,Delete'); $out=[IO.File]::Create("$sc\$n"); $in.CopyTo($out); $out.Close(); $in.Close()
}
Get-ChildItem $sc | % { "$($_.Name) $($_.Length)" }
& 'C:\Program Files\Trellis\bin\node.exe' --version
