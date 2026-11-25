---
title: T206 operate.mjs drawer tabs and dynamic slot loading
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_c05e36b8
id: l-7946ce51
scope: repo
status: active
src: agent
---

Used createTabRegistry() in operate.mjs for the bottom drawer (Approvals, Alerts, Audit, Findings) via ops.mjs, renderApprovals, renderAudit, and renderFindings so it does not pollute the shared page registry. Parallel wave-15.1 slots (#stage-slot, #terminal-slot, #assist-slot, #flow-slot) use dynamic import() with opts overrides so operate.mjs runs cleanly before T205/T208/T209/T213 merge. Pane choices and mission selection persist per mission in sessionStorage.
