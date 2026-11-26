---
title: Overlord agents get the pane toolset; assist and planner reach the main machine
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_9ecd4077
cost: { minutes: 13, tokens: 168452 }
id: l-c242b353
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/aux-node/src/fleet.ts
---

Decided: agents/*.toml are owner config, so aux-node/src/agent_profiles.ts ensureOverlordAgentProfiles (run from wire_ui_overlord on start) only ADDS: pane appended to overlord.toml and overlord-assist.toml toolsets (withToolset keeps every other key), assist and worker profiles created when missing (worker only once the planner has a model). There is no agents_defaults Go file and no installer that writes these tomls, so the migration lives in aux-node. Agent Chat: the pane tools come from the profile toolset (agent-runtime already has the pane host on ryzen); a minion pane in the canvas is reached by an answer field pane_act routed by pane_route.ts over terminal.run {command:pane_op, pane_op} and terminal.out {pane_op_result}, same carrier idea as open_app (no new fleet kind); minion side in wire_ui_minion.ts. Planner: plan_self.ts adds an overlord row (capabilities main-machine, host:<hostname>) to the fleet.status the planner sees, so minion:<overlord id> validates in parsePlanReply instead of being refused and re-planned onto a minion. Ruled out: editing mission/src/plan (not in owns; the card names planner/ and mission/ which do not exist, the dir is plan/). Watch out: only planning sees the overlord row; dispatch (fleet.ts minionDirectory) does not, and the overlord has no TaskRunner, so a step assigned to the main machine is logged as 'waits: no online minion fits' until a local runner is added. assist.ts test no longer bans the word key (pane_act key press), still bans api key, token, secret.
