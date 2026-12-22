# cu45 live proof: a small form with a password box and a plain box (winforms or wpf), or a plain window that covers it.
# state.txt says what the boxes hold: for the password box only how many characters.
param([string]$kind, [string]$unused, [int]$x = 300, [int]$y = 300, [int]$onTop = 0)
$state = 'C:\Users\Public\cu45-proof\state.txt'
if ($kind -eq 'wpf') {
  Add-Type -AssemblyName PresentationFramework
  $w = [System.Windows.Window]@{ Title = 'cu45 form'; Left = 300; Top = 300; Width = 420; Height = 200 }
  $c = [System.Windows.Controls.Canvas]::new(); $pw = [System.Windows.Controls.PasswordBox]@{ Width = 300; Height = 24 }; $tb = [System.Windows.Controls.TextBox]@{ Width = 300; Height = 24 }
  [System.Windows.Controls.Canvas]::SetLeft($pw, 10); [System.Windows.Controls.Canvas]::SetTop($pw, 5); [System.Windows.Controls.Canvas]::SetLeft($tb, 10); [System.Windows.Controls.Canvas]::SetTop($tb, 55)
  [void]$c.Children.Add($pw); [void]$c.Children.Add($tb); $w.Content = $c
  $t = [System.Windows.Threading.DispatcherTimer]@{ Interval = [TimeSpan]::FromMilliseconds(100) }
  $t.add_Tick({ "password box holds $($pw.Password.Length) characters (focus $($pw.IsKeyboardFocused)), plain box holds [$($tb.Text)] (focus $($tb.IsKeyboardFocused))" | Set-Content $state -NoNewline }); $t.Start()
  [void]$w.ShowDialog()
} else {
  Add-Type -AssemblyName System.Windows.Forms
  $f = [System.Windows.Forms.Form]@{ Text = $(if ($kind -eq 'cover') { 'cu45 cover' } else { 'cu45 form' }); StartPosition = 'Manual'; Location = "$x,$y"; Size = '420,200'; TopMost = [bool]$onTop }
  if ($kind -ne 'cover') {
    $pw = [System.Windows.Forms.TextBox]@{ Location = '10,5'; Width = 300; UseSystemPasswordChar = $true }; $tb = [System.Windows.Forms.TextBox]@{ Location = '10,55'; Width = 300 }
    $f.Controls.AddRange(@($pw, $tb))
    $t = [System.Windows.Forms.Timer]@{ Interval = 100 }
    $t.add_Tick({ "password box holds $($pw.Text.Length) characters (focus $($pw.Focused)), plain box holds [$($tb.Text)] (focus $($tb.Focused))" | Set-Content $state -NoNewline }); $t.Start()
  }
  [void]$f.ShowDialog()
}
