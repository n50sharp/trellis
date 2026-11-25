---
title: mission_finding runs in the agent; owner steer rides turn.steer
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_80b47a4a
cost: { minutes: 13, tokens: 164636 }
id: l-c25ab717
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/t080.test.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/tools/src/index.ts
  - aux/packages/tools/src/mission.ts
  - aux/packages/tools/src/registry.ts
  - schema/v1/aux-api.json
  - aux/packages/tools/src/pane.ts
  - aux/packages/context/src/view.ts
  - aux/packages/mission/src/runner/run.ts
---

Decided: mission_finding is a tools-package ToolSpec (tools/src/mission.ts) that runs inside agent-runtime, because the aux-node findingToolHandlers are aux.v1 handlers the agent process cannot call. Mission ids come from turn.run params.mission (set by missionAgentPort from the runner's mission_id/task_id, forwarded by chat.send in aux-node api.ts) into ToolContext.mission; the schema rejects model-supplied mission_id/task_id. The tool is hidden unless the turn carries a mission. Owner steer: new bus method turn.steer (loop.ts steerTurn) queues text; convertToLlm (async) drains it via injectSteers, which ledgers kind steer and ingests a user message before the next model call. No running turn: kind follow_up, prepended to the next turn prompt; a steer arriving after the last model call is also moved to follow_up. aux.v1 chat.steer forwards it; minion TaskRunner.steer (fleet/minion/intake.ts) handles non-mission tasks, missionAgentPort passes the steers the mission runner hands back from io.step. Ruled out: pi agent.steer (the agent context comes from the compiler ctxState, not agent.state.messages). Watch out: ingest must get no turn_id or it swaps in the turn prompt; session rebuild from the ledger ignores steer/follow_up kinds; mission_finding has no evidence blobs (no blob.put from the agent); schema/v1/aux-api.json not updated for chat.steer or chat.send mission (outside owns); a mission steer arriving after the last tool batch stays in the runner.
