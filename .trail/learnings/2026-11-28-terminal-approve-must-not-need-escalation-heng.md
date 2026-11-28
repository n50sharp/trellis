---
title: terminal approve must not need escalation.consume
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_b5825333
cost: { minutes: 1, tokens: 38709 }
id: l-aec9dbc9
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/owner_ask.ts
---

Decided: askOwnerToRun (tools/src/owner_ask.ts) tolerates a forbidden escalation.consume. Core allows consume for PermAux only, and an owner decision made in the overlord chat reaches the agent only as state=approved, so a hard consume made Approve never run. The escalation is raised per command and read only by that wait, so it is single-use already. Ruled out: consume in aux (needs a bus method, not owned). Watch out: other consume errors (conflict, expired) still refuse. Minion chat still runs on its first agent (wire_ui_minion.ts, not owned).
