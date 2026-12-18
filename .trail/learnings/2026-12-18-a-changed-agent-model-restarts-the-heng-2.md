---
title: "A changed agent model restarts the idle agent at its next start; Welcome shows the agent files' model"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_f4518139
cost: { minutes: 13, tokens: 40060 }
id: l-2750f885
scope: repo
status: active
replaces: l-16b98164
src: agent
touches:
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/aux-node/src/api.ts
---

## Decided
- An agent process keeps the model it got at bus.hello until it stops (mr0 proof). AgentManager.startAgent (agents.ts:473) now compares the model in agents/<agent>.toml with ActiveAgentEntry.runningModel (agents.ts:127). When they differ and switchesModel (agents.ts:518) says the process is free, it stops that process and starts a fresh one inside the same `starting` task, so two starts at once make one new process. Covers a Welcome save and a hand edit (owner option A).
- switchesModel keeps the old process while a turn or an exec_approval.watch is in flight, a start is in progress, the agent is paused, or it is the background agent. The first start after that does the switch.
- trackCalls (agents.ts:605) sets runningModel when the process accepts a model.set of scope agent (aux.v1 model.set switches live), so the next start does not restart it. Session scope does not count.
- Welcome view() shows the agent files' model (fileModel, welcome.ts:155, overlord first); provider from models.toml, else the preset listing it (providerOf, welcome.ts:169).

## Tried and ruled out
- Switching live with bus model.set instead of a restart: the agent resolves the model in the catalog it got at hello (agent-runtime loop.ts setModel), so a model Welcome just added to models.toml is refused.
- welcome.json with only name/by/setup flags: it still keeps provider/model, used only when no agent file has a model (minion; the mr0 save test reads it).

## Watch out
- NOT DONE, needs a file outside the mr1 card: aux.v1 model.set (api.ts:507) rewrites the file BEFORE calling startAgent, so startAgent sees a changed file and restarts the agent (api.test.ts lifecycle: launches 3, expected 2). Fix: call startAgent before rewriteAgentModel.
- Only `model` is compared; lanes, fallback or rules changes still wait for a stop.
- Like the M6 idle stop, a caller holding a launch id from startAgent can lose that process to another caller's switch before its turn.run.
