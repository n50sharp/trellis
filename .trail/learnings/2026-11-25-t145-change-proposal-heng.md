---
title: T145 change proposal
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_1f926e18
cost: { minutes: 3, tokens: 68256 }
id: l-48c3bca4
scope: repo
status: active
src: agent
touches:
  - aux/packages/fleet/src/minion/change.test.ts
  - aux/packages/fleet/src/minion/change.ts
---

proposeT1Change (fleet/minion/change.ts) is dependency-injected: classify, runGate, append, send in that order; gate fail never sends. fleet package lacks pi-schema, so the ToolSpec schema is a literal JSON schema. wire_changes_minion.ts takes optional registerTool/readCandidate/skills deps because fleet.ts (not owned) passes none yet; createSkillAdopter is still the T147 stub (throws, caught, onError). Run pnpm from aux/, not the worktree root, or it creates stray package.json.
