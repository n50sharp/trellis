---
title: "cu44: map string agent names for nodePaneAgent in wire_services.ts"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3ed9c060
id: l-676817a6
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/wire_turns.ts
---

Decided: map lazy.listAgents() (Promise<string[]> from wire_turns.ts:114) to Array<{ agent: string }> at aux/packages/aux-node/src/wire_services.ts:616 before passing to nodePaneAgent (aux/packages/aux-node/src/fleet.ts:152). Matches the existing pattern at aux/packages/aux-node/src/wire_turns.ts:406. Checked all callers of nodePaneAgent via trail callers and rg: only wire_services.ts:616 (bug) and fleet.test.ts:265-295 (already passes { agent } objects). Watch out: passing string[] causes a.agent to be undefined, so nodePaneAgent returns undefined and learn_trials.ts:520 falls back to 'overlord'.
