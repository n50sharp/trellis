---
title: "cu1 diagnosis: Ryzen desktop baseline, no-bytes error, apps, Nous 1214"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_eb9c529a
cost: { minutes: 8, tokens: 131816 }
id: l-09c54ee5
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu1-diagnose.md
  - aux/packages/agent-runtime/src/loop.ts
  - docs/v1.4.0/cu1/aux-launcher.raw.txt
  - docs/v1.4.0/cu1/apps.out.txt
---

Decided: no product change. 'No screenshot bytes' (aux/packages/agent-runtime/src/loop.ts:340) comes from add-on tab panes (ids x-*): browserext/service.ts:1263-1266 answers kind screenshot ok with text only; only desktop:* ids get bytes (aux-node/src/panes.ts:1050 desktopShotRpc). Ledger rows 83992..88998 are all x- ids. Ryzen: TRELLIS_UIA_USER set in aux-run.cmd line 6, helper runs in session 1, Open app Notepad works (11 s). Both Google Earth Pro 7.3.7.1463 and Excel 365 are installed. Nous lists deepseek/deepseek-v4.1-flash-1214 (text+image). Frame times (helper Shot median ms): Calculator 24, Notepad 165, Excel 333, Earth 275-499; Earth PrintWindow globe area is flat white while Earth is behind other windows. Ruled out: launching apps outside the task job (10 of 10 survived). Watch out: (1) the vision model key 'Deepseek v4.1 flash' in Ryzen models.toml is sent as the model name and Nous answers 404; (2) after the helper stopped, the next Open app got 502 uia_unavailable, self-recovery NOT proven; (3) NOT done: force-stopped-task survival x3 (drv-survive.ps1 -Variant stopped), explorer.exe launch, Earth foreground picture; (4) loop.ts:340 has no owning card. Notepad pid 55336 was left open on Ryzen. Evidence in docs/v1.4.0/cu1/.
