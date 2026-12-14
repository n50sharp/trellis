---
title: "K11: MinionPaneRow mission_id from session_id"
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_1cd3608d
id: l-5babed8b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/minion_pages.ts
---

Decided: extract mission_id in createMinionPaneHost().row() (aux/packages/aux-node/src/wire_ui_minion.ts) from p.mission_id or p.session_id ('mission:<id>:...') and add mission_id?: string to MinionPaneRow (aux/packages/aux-node/src/minion_pages.ts) because minion-operate.mjs visiblePanes() filters by paneMissionId(p) and rows without mission_id never matched a selected mission. Ruled out: changing minion-operate.mjs paneMissionId(), because it already checks both mission_id and session_id. Watch out: ryzen-test.sh expects directory names (aux-node mission), not @trellis/... package names.
