---
title: "D32: planning runs on a no-tools planner profile; minion approvals forwarded"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_332c9a80
cost: { minutes: 9, tokens: 176810 }
id: l-dec03bdc
scope: repo
status: active
src: agent
---

Decided: mission planning (plan/turn.ts planMission) asks overlordRunTurn (wire_turns.ts) for profile overlord-plan (agent_profiles.ts PLANNER_PROFILE, toolsets memory+history, locked); missing planner -> overlord-assist, else the turn fails. It NEVER falls back to the full overlord agent: that is how execute_code/mission.plan approvals showed up in the mission chat in the v0.10.9 live check. The prompt no longer says the agent may call mission.plan (everything is in the prompt). upgradeOldToolsets (skills_home.ts) now strips files/terminal/code_exec/delegate/restart from assist and planner profiles even when toolsets_locked = true; restrictAssistToolsets also adds a toolsets line when an old file has none. Failed-plan reason: PlanTurnDeps.say, wired in missions.ts to assist.ts postMissionChatLine (writes assist.json of the mission's current session, deduped on last message) because the assist service lives in wire_ui_overlord.ts. extractJson now scans balanced objects, so fenced blocks, prose and stray braces parse; repairPrompt demands ONE JSON object. Machine names: assist.ts findMachine (node, name, name without bracket part, host; case-insensitive) used for to:, take_work and tell_machine. Minion approvals: fleet.ts minion forwards every chatApprovals notice as terminal.out {minion_approval}; the overlord fleet subscribes terminal.out and calls chatApprovals.notice({...n,node:from,summary:'<machine>: ...'}) so the existing canvas approve route forwards the decision to that node. Watch out: main_wiring.test.ts (not in owns) had to list overlord-plan in its fake agent.list; wire_ui_overlord.ts still labels talk machines without host, so findMachine relies on the bracket-stripped name.
