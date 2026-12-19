---
title: overlord profile persona carries the worker step rules (k62h)
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_ecfc1d5a
cost: { minutes: 9, tokens: 68764 }
id: l-f66d6756
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/fleet.ts
---

Decided: mission steps on the main machine run on agent overlord (fleet.ts selfAgent picks overlord because worker.toml has no core account), so the fix is in the overlord.toml persona, not a new core account. agent_profiles.ts upgradeOverlordPersona appends STEP_RULES_BLOCK (WORKER_PERSONA + PANE_HELP, imported, one copy) after the owner's own persona words; ensureOverlordAgentProfiles runs it in migrate() for name overlord only. Idempotent: the block head carries a hash of the words, so a changed PANE_HELP replaces the old block. Multi-line TOML persona left alone; a missing persona line gets the block alone. Ruled out: changing selfAgent in fleet.ts to pick worker (no core account, proc: agent worker does not exist); a second copy of the pane text. overlord-assist (ASSIST_SYSTEM_PERSONA) untouched. Watch out: the overlord agent also serves judging turns (wire_turns.ts overlordRunTurn), they now see the pane rules too, not measured. NOT PROVEN: that the wording of real step replies improves (k62a V2); the A1-A4 before/after measure is the orchestrator's on Ryzen after install. fleet.ts and fleet.test.ts were not changed.
