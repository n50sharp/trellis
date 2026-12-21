Get-Date -Format o
Get-Process | Where-Object { $_.ProcessName -match '^(notepad|calc|CalculatorApp|googleearth|EXCEL|mspaint|ApplicationFrameHost|Paint.*)$' } | Sort-Object ProcessName,Id | ForEach-Object { 'P pid=' + $_.Id + ' name=' + $_.ProcessName + ' session=' + $_.SessionId + ' start=' + $_.StartTime.ToString('o') }
