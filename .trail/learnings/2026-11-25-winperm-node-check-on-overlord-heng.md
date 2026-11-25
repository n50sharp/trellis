---
title: winperm node check on overlord
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_141ceb94
cost: { minutes: 1, tokens: 37110 }
id: l-222c1f0c
scope: repo
status: active
src: agent
---

Node-online check moved from winperm.ps1 (minion has no fleet registry, node list returns EConflict) to winperm-win.sh, run on overlord after -AfterReboot. Recovery check now requires every sc qfailure action be RESTART (last action repeats forever).
