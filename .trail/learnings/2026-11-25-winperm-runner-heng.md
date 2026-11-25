---
title: winperm runner
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_141ceb94
cost: { minutes: 1, tokens: 41855 }
id: l-880d6d3d
scope: repo
status: active
src: agent
---

scripts/winperm.ps1 checks Defender, TrellisBoot service, Authenticode, doctor, kill/restart, -Reboot/-AfterReboot; winperm-win.sh drives it over ssh, --dry needs no host. Not run on a real host (no Windows tools here); 'restart without limit' is judged as RESTART actions only, no REBOOT/RUN. Node online check uses local 'trellisd node list' matching COMPUTERNAME; adjust -NodeName if the node id differs.
