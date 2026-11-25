---
title: winperm antivirus check accepts third-party AV; runner layout
author: Heng
date: 2026-11-25
branch: main
id: l-74538535
scope: repo
status: active
replaces: l-880d6d3d
src: agent
touches:
  - docs/windows-permanent.md
  - scripts/winperm-win.sh
  - scripts/winperm.ps1
---

Decided: scripts/winperm.ps1 'live antivirus' passes on Defender real-time OR an active Security Center product (productState bit 0x1000), because ryzen runs Trend Micro/Bitdefender with Defender passive. The node-online check runs on the overlord in scripts/winperm-win.sh (--node / WINPERM_NODE), not in winperm.ps1 (no -NodeName). No reboot unless -Reboot (owner 25 Nov).
