# cu43: Kheira stops re-reading every chat message from the ledger every 5 seconds

Why: see `docs/v1.4.0/cu42-slow-to-answer-diagnose.md` (cu42). Every 5 seconds the main machine asked for its list
of agents, even with no work waiting. That list also counts each agent's chats, so it read every chat message ever
written. The page server is busy with that reading and answers late.

## What changed

| Where | Change |
| --- | --- |
| `aux/packages/fleet/src/dispatch/send.ts` `dispatchReady` | With no task ready, the pass stops before asking for the machine list. |
| `aux/packages/aux-node/src/agents.ts` `nodeAgentNames` | New: the agent names from this process's profiles. No ledger read. |
| `aux/packages/aux-node/src/wire_turns.ts` `createAuxTurns` `listAgents` | Answers with `nodeAgentNames`. It asks `agent.list` only where the process has no profiles. |
| `aux/packages/aux-node/src/fleet_status.ts` | `ledgerRead` and `ledgerReadImported` pass the `kinds` filter on. Before, they dropped it. |
| `aux/packages/aux-node/src/wire_learn.ts` `recommendationLines` | Asks the ledger only for `mission_recommendation`. |

`agent.list` is unchanged: it still returns the session counts to whoever asks.

`listAgents` on the agent turns only ever returned names, so every look for a name goes through this one place:
the dispatch list and the main machine's own agent (`fleet.ts`), the minion's default agent, the skill test pane,
the planner's first look, and the minion's chat page. The review asked for these (from cu42's review).

Stopping early in `send.ts` alone is not enough. A task that waits for a machine that is offline stays ready, so
every 5 second pass still needs the machine list.

## Test proof (Ryzen, 1,200 message events in the test ledger)

Before = main's product code under the final tests. After = `6c8251fd`. Numbers are reads of `user_msg`,
`assistant_msg` or `bg_job_run` through `ledger.read`.

| Case | Before | After |
| --- | --- | --- |
| 3 ticks, nothing ready | 12 | 0 |
| one task ready for the main machine (`selfAgent`) | 16 | 0 |
| 3 ticks, one task waiting for an offline machine | 12 | 0 |
| a task for a minion with no agent named (`nodeDefaultAgent`) | 8 | 0 |
| the agent for a test pane (`nodePaneAgent`) | 4 | 0 |
| two planner turns (`overlordRunTurn`) | 4 | 0 |

The `kinds` tests, the no-ready-task test and the `nodeAgentNames` test also fail before.
Before: aux-node 1232 pass, 9 fail; fleet 117 pass, 1 fail. After: aux-node 1241 pass, 0 fail; fleet 118 pass, 0 fail.

## Every other timer in the aux-node process (step 4)

Read from the code, not measured on a running machine. Only the dispatch tick re-read the whole history on a timer.

| Timer | What it reads from the ledger |
| --- | --- |
| `fleet.ts` dispatch tick, 5 s | Was the full read. Fixed here. |
| `wire_trust_overlord.ts` tick, 1 s | New events only (keeps its place). |
| `missions.ts` poll, 1 s or 5 s | New events only (keeps its place). |
| `memory.ts` projector, 1 s or 15 s | New events only (place kept in `node.db`). |
| `wire_ui_overlord.ts` `pollSelf`, 1.5 s while a hand-off waits | New events only. |
| `mission/src/terminal/toolfeed.ts`, 2 s | New events only. |
| `learn_trials.ts` arrival check 2 s, trial check | No ledger read. Its agent pick now takes names only. |
| `wire_services.ts` browser tab binding 3 s; `stop.status` poll | No ledger read seen. |
| `agents.ts` idle sweep | No ledger read in the sweep. |
| `background_gate.ts`, `background.ts`, `cron.ts`, `skills_sync.ts`, `skills_home.ts`, `kanban/api.ts`, `otlp.ts`, `sweeper.ts`, `wire_tail_overlord.ts`, `wire_changes_minion.ts`, `mem_meter.ts`, `browser_ext.ts`, `browserext/service.ts`, `panes.ts`, `learn_api_capture.ts`, `voice/server.ts`, `correlate.ts`, `step_loop.ts`, `scheduler.ts` | A search of each file found no `ledger.read` or `agent.list` call. |

## Still reads the whole history (not on a timer, not changed here)

| Path | When | Why left |
| --- | --- | --- |
| `agent.list` from the command line | When a person runs it. | It wants the session counts. |
| `sessions.ts` `listSessions`, `getSessionHistory`; `spend.ts`; `memory_history.ts` `listCapsules` | When asked for (see the table in cu42). | Not on a timer. |

The old-mission scan (`overlord_chat.ts`) also starts from the first event, but since the `fleet_status.ts` change it
asks only for mission events.

## Found, not fixed (older bug, file not in this card)

`aux/packages/aux-node/src/wire_services.ts:616` gives `nodePaneAgent` a list of plain names. `nodePaneAgent`
(`fleet.ts`) expects `{ agent }` objects, so it finds nothing: it returns `undefined`, and the caller falls back to
"overlord" (`learn_trials.ts`). On a minion that has no "overlord" account the hidden test pane cannot open. The
same line is on main (from R150, 7 Dec). Seen on Ryzen: with that shape the new test got `undefined`.
The fix is one line in `wire_services.ts`.

## Verified and not verified

- VERIFIED (test on Ryzen, table above): none of the six cases reads a message event.
- VERIFIED (test on Ryzen): the `kinds` filter reaches the ledger through `fleet_status.ts`; the step advice asks only
  for recommendations and returns the same lines.
- NOT VERIFIED: that Ryzen's `mem` line drops from about 2.6 GB per 5 minutes. Nothing was installed. The
  orchestrator measures after the next install.
- GUESS: that this is what makes the phone show "Connecting... Kheira is slow to answer". cu42 shows the reading in
  code; the link to the slow answer has not been measured.
