Get-Date -Format o
Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | Sort-Object CreationDate | ForEach-Object { "explorer pid=$($_.ProcessId) parent=$($_.ParentProcessId) started=$($_.CreationDate.ToString('o')) cmd=" + $_.CommandLine }
