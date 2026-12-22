# cu47: a window of our own with one classic Windows edit box (a password box when asked)
param([string]$kind)
Add-Type -AssemblyName System.Windows.Forms
$f = [System.Windows.Forms.Form]@{ Text = 'cu47 form'; StartPosition = 'Manual'; Location = '300,300'; Size = '460,160' }
$f.Controls.Add([System.Windows.Forms.TextBox]@{ Location = '10,40'; Width = 400; UseSystemPasswordChar = ($kind -eq 'password') })
[void]$f.ShowDialog()
