---
title: D70 planner falls back to overlord-assist which has pane_open
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_b9ec7b1a
id: l-421fed8c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.test.ts
  - core/cmd/trellisd/assist_account.go
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/wire_turns.test.ts
---

Ruled out: plan/turn.ts passes profile PLANNER_PROFILE ('overlord-plan'), plan/fanout.ts creates tasks only on mission.start, operate.mjs renderPanePickers only embeds already-open panes, mission-setup.mjs only POST/PATCHes missions, and canvasstate/ stores/lists existing panes. Found cause outside owns: core/cmd/trellisd/assist_account.go (lines 17-48) creates a core account for 'overlord-assist' but never 'overlord-plan'; aux/packages/aux-node/src/wire_turns.ts (line 239) falls back from PLANNER_PROFILE to 'overlord-assist' when 'overlord-plan' has no core account; aux/packages/aux-node/src/agent_profiles.ts (line 26) gives 'overlord-assist' ASSIST_TOOLSETS including 'pane' (pane_open). So on a real node, planning runs on 'overlord-assist' with pane_open and can open apps before Run. Existing test aux/packages/aux-node/src/wire_turns.test.ts (lines 176-205) asserts this fallback. Watch out: do not edit files outside owns; fix requires either creating the overlord-plan account in core or removing the pane-capable fallback in wire_turns.ts.
