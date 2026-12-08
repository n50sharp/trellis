---
title: "R182: agent notes budgets x3 (6600/4125), old defaults raised on load"
author: Heng
date: 2026-12-08
branch: v1020-r182
id: l-38bdb8de
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/config.ts
---

Decided (Cheng R182, both minion and overlord): DEFAULT notes budget memory_chars 2200->6600, user_chars 1375->4125 in agent-runtime/src/profile.ts PROFILE_DEFAULTS, skills/src/notes.ts DEFAULT_BUDGETS and aux-node/src/config.ts DEFAULT_NOTES. No profile file written by ensure-defaults (agent_profiles.ts) carries a [notes] table, so every agent kind (overlord, assist, planner, worker, minion) takes the default; no Go or installer file holds the numbers. A stored value of exactly 2200 / 1375 is treated as the old default and raised on load in all three loaders (resolveProfile, loadBusProfile, Notes.limit); any other owner value is kept. Ruled out: rewriting the toml files (nothing writes [notes]). Watch out: an owner who deliberately set exactly 2200/1375 gets 6600/4125 too (indistinguishable). Tests: helpers.test.ts, notes.test.ts, aux-node profile.test.ts.
