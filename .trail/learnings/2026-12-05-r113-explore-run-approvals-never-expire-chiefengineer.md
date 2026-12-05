---
title: "R113: explore/run approvals never expire; e2e A20/A22/A23 partly test-script faults"
author: chiefengineer
date: 2026-12-05
branch: review/r113-stocktake
id: l-7ab0ec86
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - core/internal/supervisor/restart_windows.go
  - aux/packages/aux-node/src/main.ts
---

FOUND (R113 review): runApprovalMessage (assist/approvals.ts) sets deadline 0 and no expires_at, and Kheira's own explore start (wire_learn.ts startWatch kheira:true) passes no waitMs, so an explore/run approval stays pending forever by design; pane approvals wait 15 min (act.ts) then stay pending with late:true. e2e A20 ('ran out of time' shown) cannot pass against that rule - decide the rule before changing code. A22/A23 run 1 failures were the e2e script counting the info line 'starting aux-node' as an error (~/trellis-demo/e2e-effibit01.py BAD regex). The 10 'read EPIPE' warns come from restart_windows.go restart-all stopping the core before ending aux, while main.ts onServiceErr logs every failed call. RULED OUT: D79 epoch-ms vs ISO (fixed, node sends both).
