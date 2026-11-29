---
title: "D32 rework: planner account fallback and model sync"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_332c9a80
cost: { minutes: 2, tokens: 48570 }
id: l-b4291dd0
scope: repo
status: active
src: agent
---

Decided: overlord-plan.toml exists as a profile file but the core only creates overlord/overlord-assist accounts, so overlordRunTurn (wire_turns.ts) now catches isMissingAgent on the planner and falls back to overlord-assist (never overlord); planMission (plan/turn.ts) turns any thrown planning turn into fail() so the reason reaches the mission chat via say. ensureOverlordAgentProfiles copies the overlord model into overlord-plan on every start because welcome save() only rewrites overlord/overlord-assist/worker (wire_ui_overlord.ts agents list belongs to R57, not edited). Watch out: the fake agent.list in tests accepts any name, so account existence is only tested with a throwing fake turn.
