---
title: D70 create overlord-plan account and forbid planner fallback to overlord-assist
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_b9ec7b1a
id: l-5b4333a9
scope: repo
status: active
replaces: l-421fed8c
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/aux-node/src/wire_turns.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - core/cmd/trellisd/assist_account.go
  - core/cmd/trellisd/assist_account_test.go
---

Decided: (1) core/cmd/trellisd/assist_account.go (ensureAssistAccount) now creates both overlord-assist and overlord-plan core accounts at serve start when overlord exists; (2) aux/packages/aux-node/src/wire_turns.ts (overlordRunTurn) no longer falls back from PLANNER_PROFILE (overlord-plan) to overlord-assist (which has pane_open in ASSIST_TOOLSETS), instead warning once and throwing 'the mission planner is not ready'; (3) aux/packages/aux-node/src/agent_profiles.ts (restrictAssistToolsets) strips PANE_TOOLSET from overlord-plan.toml too via PLANNER_FORBIDDEN. Ruled out: plan/turn.ts, plan/fanout.ts, operate.mjs, mission-setup.mjs, and canvasstate/ do not open apps before Run. Watch out: never let PLANNER_PROFILE fall back to overlord-assist or any pane-capable profile.
