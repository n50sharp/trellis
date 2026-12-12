---
title: Why a turn stopped is one value with a fixed order; the agent loop is a facade over five modules
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_fef84285
cost: { minutes: 1, tokens: 2193 }
id: l-33749c16
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/turn_stop.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/agent-runtime/src/idle_capsule.ts
  - aux/packages/agent-runtime/src/steer.ts
---

## Decided
- A turn's outcome is one value, `turn.stop: TurnStop` (agent-runtime turn_stop.ts), set only through `stopTurn`. It replaced eight flags (budgetStop, capHit, wallCapHit, denialBreakerDetail, visionStopDetail, errorResult, cancelled, clarifyText). `wallCapHit` only repeated `capHit.reason === "wall_cap"`.
- The order is the policy: budget > cap > denial > vision > error > cancelled > clarify (the key order of `STOP_TABLE`). A stronger cause replaces a weaker one whenever it arrives. Of two causes of the same kind, the first stays. That is not plain "first writer wins": a cancel followed by a wall cap must still end as wall_cap, as the old finalizeTurn did.
- `STOP_TABLE` maps each cause to its stop reason, closing text, guard notice and error event. `finalizeTurn` (loop.ts) applies `stopPlan` in a fixed order: guard notice, closing text, error event, then T3 compaction (skipped when the reason is error or cancelled).
- `turn.abortAll()` (built in runTurn) is the one abort fan-out (own calls, delegated children, the session's agent) for the wall timer, the hard stop and cancelTurn. `stopSession` keeps its own two-line abort.
- loop.ts (966 lines) is the RPC facade. Modules take the runtime as `rt: AgentRuntime` (a type-only import, so no runtime import cycle) and read its fields, which are therefore public now. session_store.ts holds sessions, the pi Agent hooks and events, and the ledger rebuild. model_call.ts holds recall, stream, retry/fallback and the budget gate. idle_capsule.ts holds compaction, the idle capsule and handover. steer.ts holds steer, btw and follow-ups. turn_stop.ts holds the step limits and every cap check (beforeTool, finishCheck, afterTool).

## Tried and ruled out
- Plain first-writer-wins, as the card worded it: a cancel or clarify landing before a cap would then hide the cap. turn_stop.test.ts pins every pair, in both orders, against the old code (it passed on commit aca04a54 using the old flags).
- `if (turn.stop) return end` in the pi finishTurn hook: pi calls finishTurn after an aborted message too (pi-agent-core agent-loop.js). The old hook still noted a wall or token cap on a cancelled turn, so `finishCheck` lets a "cancelled" stop through to those checks.
- Deleting agent-runtime redact.ts: background/handover_job.ts and helpers.test.ts still import it, and they were outside this card's files. aux-sdk now exports redactSecrets; loop, fast_privacy and index import it by package name.

## Watch out
- Two small changes, both only in races. (1) Between two caps (or two clarify questions) in one tool batch, the first one's words now show; before, the last one's did. (2) A turn whose final stop is a cap, but which had also been cancelled or had errored, may now get the T3 compaction.
- Also accepted, both races with a cancel: a denial or vision stop that was also cancelled now gets the T3 compaction; and a clarify hidden by a later cancel no longer ends the pi loop in `finishCheck`, so pi may start one more round on the aborted signal (extra turn_start; a queued steer is ingested instead of kept as a follow-up). The stop reason stays the same in both. The fix would be a remembered cancel flag, which is what N11 removed.
- No tsc exists in the repo; Node strips types at load. A type imported without `type` fails at import time ("does not provide an export named"). `node --check file.ts` parses TS and catches non-erasable syntax, but not types.
- The modules import each other's functions in a cycle (session_store <-> idle_capsule, turn_stop <-> session_store). That is safe only while no module runs an imported function at top level.
