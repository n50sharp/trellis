---
title: "minion pages: loopback server, own flow, welcome.json reuse"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_6ab771b5
cost: { minutes: 14, tokens: 238279 }
id: l-dcf3db4a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/minionui/index.ts
  - aux/packages/mission/src/minionui/ui.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/mission/static/join.html
  - aux/packages/mission/static/join.css
  - aux/packages/mission/static/join.mjs
  - aux/packages/mission/static/join.test.mjs
  - aux/packages/mission/static/minion-operate.html
---

Decided: a minion serves its pages from minion_pages.ts (startMinionPages) bound to 127.0.0.1 only (default port 4480, aux.toml [minion_pages] enabled/port), with Host and Origin checks; wired from main.ts only when the fleet role is minion via wireMinionPages in wire_ui_minion.ts (join from core fleet.status: unpinned=none, connecting=pending, connected/read-only=joined; tasks from a task.assign tracker plus TaskRunner.state; chat = one turn to the default agent). The flow/finish/reset/welcome/join/assist/provider APIs live in mission/src/minionui/ui.ts (createMinionUi); the setup record is the existing <state>/welcome.json with merged fields role/setup_complete/completed_at (Welcome save rewrites the file, so ui.ts re-merges them). Step rule: after Welcome the step stays 'join' until Finish (Finish lives on join.html), setup_complete => always 'operate'. Reset deletes welcome.json only; the join (core state and minion-join.json) stays. Ruled out: editing welcome.mjs/flow-nav.mjs/welcome.ts (not owned): an unknown step 'join' falls back to mission-setup.html which the minion server 302s to /mission/, and the minion serves its own role-aware flow-nav.mjs from src/minionui (drop it once the shared bar reads role). Watch out: the AI key cannot be stored from a minion (the vault is core-side, no aux RPC), so POST /ops/setup/provider with a key answers 503 rather than dropping it; the pasted join line is only saved (minion-join.json, 0600) and shows pending, nothing runs it, a core join call is still needed; the task list is in-memory since start.
