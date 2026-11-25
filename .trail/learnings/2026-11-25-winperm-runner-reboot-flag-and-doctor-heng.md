---
title: winperm runner reboot flag and doctor verdict (scoped to the winperm files)
author: Heng
date: 2026-11-25
branch: main
id: l-a80a470e
scope: repo
status: active
replaces: l-6956a2fa
src: agent
touches:
  - scripts/winperm-win.sh
  - scripts/winperm.ps1
  - docs/windows-permanent.md
  - scripts/e2e009-win.sh
  - scripts/e2e008-win.sh
---

Decided: scripts/winperm-win.sh defaults to the no-reboot first half; the reboot half runs only with --reboot (owner rule: never reboot the owner's PC unasked; it used to reboot by default and needed --no-reboot). winperm.ps1 'trellisd doctor' now checks Test-Path first: with no install, & $Exe throws CommandNotFound and $LASTEXITCODE is the stale 1060 from sc.exe qfailure, a misleading detail. Ruled out: the SYSTEM-mode /TR '-Pattern '<regex>'' quoting in e2e008/e2e009-win.sh is fine; a probe on ryzen showed Task Scheduler's powershell -File strips the single quotes. Watch out: winperm needs a real install.ps1 install (TrellisBoot service) and an Authenticode-signed exe on the host; without both the first half fails at 'service exists'.
