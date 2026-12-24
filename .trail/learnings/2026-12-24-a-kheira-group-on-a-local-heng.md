---
title: "A Kheira group on a local network: how the Windows installer decides and what it sets up"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_0842dc0f
cost: { minutes: 13, tokens: 37254 }
id: l-2a651819
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.ps1
  - packaging/get/test-install.ps1
  - scripts/test_install.py
  - scripts/test_install_overlord.py
  - scripts/test_install_service.py
---

## Decided
- The kind of a group is found before any switch is judged (Get-GroupKind): core.toml first; when an uninstall that kept the state removed it, core/lan/link.key or a pin with a `lan:` key means local, core/tailnet or any other pin means Tailscale. So -Network can be refused in both directions (Assert-NetworkSwitches), and a kept group is never asked, because a group must not change its kind by accident.
- Get-LocalNetworkPlan is pure: what was found goes in, steps come out (stop, ask, or use + config, firewall, certificate). Resolve-LocalNetwork calls it a second time with the chosen address, so a Public network or a taken port is judged for the address in use and not for the others.
- An upgrade of a local main machine looks at no address and no port: its own core holds 4443 and 4222. Its ranges are read from core.toml (Get-LocalRanges) and both firewall rules are made again from them.
- The certificate is found by its whole subject `CN=Kheira (<name>)`, with the name made as MachineName in core/internal/lannet/lannet.go makes it (ConvertTo-MachineName). When the two would differ, Add-RootCertificate does not trust it: -Uninstall could not find it again.
- A Tailscale install writes no network key, because a 1.4.7 core refuses a key it does not know.
- In a local join line get_url may hold an IPv6 address in brackets, because getBase in core/internal/fleetd/invite.go writes it so. A Tailscale line stays as strict as before.

## Tried and ruled out
- ValidateSet for -Network: a wrong value would exit with 1 and not with 2.
- The drive Cert: and Import-Certificate: Windows PowerShell 5.1 started from pwsh cannot load them. X509Store works in both (Open-RootStore).
- $env:COMPUTERNAME for the name: it ends after 15 characters. Dns.GetHostName does not.
- Printing a reason with the states denied and revoked: `trellisd realm status` prints RealmStatus (core/internal/fleetd/overlord.go), which has no field reason. The older quarantined line in Install-Trellis reads that missing field too and prints nothing behind the colon; not changed here.

## Watch out
- A function or alias that fakes the firewall and the trusted roots must be an alias when the installer runs as a script (net-fakes.ps1 in test-install.ps1): a script's own function wins over a function of the caller, an alias wins over both. test_one_place_for_the_firewall_and_for_the_trusted_roots keeps New-NetFirewallRule and X509Store in one place each, else a test could reach the real machine.
- Commands of a Windows module do not see the script's $ErrorActionPreference: Set-FirewallRules says -ErrorAction Stop itself.
- Test-CanAsk decides if a person is there; without it a script would wait for ever at Read-Host.

Not done, not shown: never run as Administrator, so the real New-NetFirewallRule, the write into the machine's trusted roots and the whole install of a local group are not verified. The installer offers IPv4 addresses only. `trellisd realm set-address`, named in the text for a main machine that does not answer, and the text of `trellisd setup` for a local group come with card ax27.
