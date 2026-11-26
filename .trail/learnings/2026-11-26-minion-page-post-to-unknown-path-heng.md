---
title: Minion page POST to unknown path is 405 not 404
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_340f7b05
cost: { minutes: 1, tokens: 33744 }
id: l-3a86b99c
scope: repo
status: active
src: agent
---

assist-panel.mjs decide(): the canvas-first POST /canvas/approvals/<id> falls back to the node-local /mission/api/assist/approval on 404, 405 or 501. minion_pages.ts answers non-GET to an unknown path with 405, so a 404-only check never reached the local route on the minion page and the pane act was never released. Test added in assist-panel.test.mjs with a 405 fake. Watch out: any new fallback check on status must include 405.
