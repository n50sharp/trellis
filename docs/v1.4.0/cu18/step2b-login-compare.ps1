# cu18 step 2b, read-only: compare the Claude sign-in of winuser and of SYSTEM (the core's account) WITHOUT printing any token or personal data.
# Prints key names, plan fields, expiry times, and only true/false for "same value in both files".
$ErrorActionPreference = "Continue"
function Load($p) { try { Get-Content $p -Raw -EA Stop | ConvertFrom-Json } catch { "READ-FAIL $p : $($_.Exception.Message)"; $null } }
$A = "C:\Users\winuser\.claude\.credentials.json"; $B = "C:\Windows\System32\config\systemprofile\.claude\.credentials.json"
$a = Load $A; $b = Load $B
foreach ($pair in @(@("winuser",$a),@("SYSTEM",$b))) { $n=$pair[0]; $j=$pair[1]; if(-not $j){continue}
  "== credentials.json $n : top-level keys = " + (($j.PSObject.Properties.Name) -join ",")
  $o = $j.claudeAiOauth
  if ($o) { "   oauth keys = " + (($o.PSObject.Properties.Name) -join ",")
    "   subscriptionType=$($o.subscriptionType) rateLimitTier=$($o.rateLimitTier) scopes=$($o.scopes -join ' ')"
    $exp = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$o.expiresAt).UtcDateTime.ToString("o"); "   accessToken expiresAt(UTC)=$exp  now(UTC)=$((Get-Date).ToUniversalTime().ToString('o'))"
    "   accessToken length=$($o.accessToken.Length) refreshToken length=$($o.refreshToken.Length)" } }
if ($a -and $b) { "== SAME VALUE in winuser and SYSTEM file? accessToken=$($a.claudeAiOauth.accessToken -ceq $b.claudeAiOauth.accessToken) refreshToken=$($a.claudeAiOauth.refreshToken -ceq $b.claudeAiOauth.refreshToken)" }
$C = "C:\Users\winuser\.claude.json"; $D = "C:\Windows\System32\config\systemprofile\.claude.json"
$c = Load $C; $d = Load $D
foreach ($pair in @(@("winuser",$c),@("SYSTEM",$d))) { $n=$pair[0]; $j=$pair[1]; if(-not $j){continue}
  $x = $j.oauthAccount
  "== .claude.json $n : oauthAccount keys = " + $(if($x){($x.PSObject.Properties.Name) -join ","}else{"<none>"})
  if ($x) { "   billingType=$($x.billingType) organizationRole=$($x.organizationRole) hasExtraUsageEnabled=$($x.hasExtraUsageEnabled) subscriptionCreatedAt=$($x.subscriptionCreatedAt) organizationType=$($x.organizationType)" }
  "   cachedExtraUsageDisabledReason=$($j.cachedExtraUsageDisabledReason) opus plan keys present: $((@($j.PSObject.Properties.Name) | Where-Object { $_ -match 'extra|usage|overage|plan|tier' }) -join ',')" }
if ($c -and $d -and $c.oauthAccount -and $d.oauthAccount) {
  "== SAME account? accountUuid=$($c.oauthAccount.accountUuid -ceq $d.oauthAccount.accountUuid) organizationUuid=$($c.oauthAccount.organizationUuid -ceq $d.oauthAccount.organizationUuid) email=$($c.oauthAccount.emailAddress -ceq $d.oauthAccount.emailAddress)" }
