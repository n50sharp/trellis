---
title: winperm runner checks
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_141ceb94
cost: { minutes: 1, tokens: 34689 }
id: l-864a4c36
scope: repo
status: active
replaces: l-880d6d3d
src: agent
touches:
  - scripts/winperm.ps1
---

scripts/winperm.ps1 checks Defender, TrellisBoot service, Authenticode, doctor, kill/restart, -Reboot/-AfterReboot; winperm-win.sh drives it over ssh, --dry needs no host. Not run on a real host. Exe path check: service PathName must be trellis-boot.exe in C:\Program Files\Trellis\bin (install.ps1 registers trellis-boot.exe, never trellisd.exe) and trellisd.exe must exist there. Node-online is checked on the overlord in winperm-win.sh, not in the ps1.
