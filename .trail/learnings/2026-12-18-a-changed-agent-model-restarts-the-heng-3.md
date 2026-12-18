---
title: A changed agent model restarts the idle agent at its next start; aux.v1 model.set starts the agent before it writes the file
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_f4518139
cost: { minutes: 1, tokens: 5635 }
id: l-ce48bb19
scope: repo
status: active
replaces: l-2750f885
src: agent
---

## Decided
- An agent process keeps the model it got at bus.hello until it stops (mr0 proof). AgentManager.startAgent (agents.ts:473) compares the model in agents/<agent>.toml with ActiveAgentEntry.runningModel (agents.ts:127). When they differ and switchesModel (agents.ts:518) says the process is free, it stops that process and starts a fresh one inside the same starting task, so two starts at once make one new process. Covers a Welcome save and a hand edit (owner option A).
- switchesModel keeps the old process while a turn or an exec_approval.watch is in flight, a start is in progress, the agent is paused, or it is the background agent. The first start after that does the switch.
- trackCalls (agents.ts:605) sets runningModel when a model.set of scope agent is SENT to the process, and puts the previous model back if the process answers ok:false or the call fails. Session scope does not count.
- aux.v1 model.set (api.ts:528-556) now runs startAgent, then rewriteAgentModel (api.ts:548), then the bus model.set, with no await between the file write and the call. Before, it wrote the file first, so startAgent saw a changed model and restarted the agent before the live switch: one launch too many (api.test.ts 'aux.v1 full lifecycle' 3 !== 2 at api.test.ts:389, Ryzen run on 8694da2d; green after).
- Welcome view() shows the agent files' model (fileModel, welcome.ts:155, overlord first); provider from models.toml, else the preset listing it (providerOf, welcome.ts:169).

## Tried and ruled out
- Switching live with bus model.set instead of a restart for Welcome/hand edits: the agent resolves the model in the catalog it got at hello (agent-runtime loop.ts setModel), so a model Welcome just added to models.toml is refused.
- Recording runningModel only when the model.set answer arrives (commit 1721cb11): it does not fix api.ts, where startAgent ran before the call, and a start racing the answer restarts an agent that is switching.
- Changing the lifecycle test to expect 3 launches: wrong, model.set switches the running process live, the extra launch is waste.
- welcome.json with only name/by/setup flags: it still keeps provider/model, used only when no agent file has a model (minion; the mr0 save test reads it).

## Watch out
- Anything that writes agents/<name>.toml and then calls startAgent restarts an idle agent on purpose (the mr1 fix). If it also switches the process live over the bus, start first, then write, then call, as api.ts does.
- Only model is compared; lanes, fallback or rules changes still wait for a stop.
- Like the M6 idle stop, a caller holding a launch id from startAgent can lose that process to another caller's switch before its turn.run.
