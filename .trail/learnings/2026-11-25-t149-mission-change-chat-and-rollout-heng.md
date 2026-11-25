---
title: T149 mission change chat and rollout
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_32d0448d
cost: { minutes: 4, tokens: 70054 }
id: l-8a848479
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/changes/index.ts
  - aux/packages/fleet/src/changes/index.ts
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/fleet/src/fleetmem/serve.ts
  - specs/011-mission-changes-code/tasks.md
  - aux/packages/mission/src/chat/api.ts
---

Decided: change_proposed/change_decided added to CHAT_KINDS in chat/project.ts so the existing approve/deny route (request_id change:<id>) is reused. changes/api.ts and rollout.ts take ports (list(), ServeDeps, ChatTasksPort) since T146 is a stub. Rollout registers report waiters BEFORE pushToNodes so a synchronous report is not missed. Watch out: changes/index.ts still exports the E_UNAVAILABLE stubs (not owned); a wiring card must re-export handleChanges/createRollout from api.ts/rollout.ts, and mission report builder was not touched.
