---
title: "Watch jobs: quick check with a learned read op and a rule in code"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_72e96490
cost: { minutes: 1, tokens: 2362 }
id: l-e718c4b9
scope: repo
status: active
src: agent
---

Decided: a watch job (mission/src/chat/work.ts ChatWork) may carry a plan (fast/checkplan.ts: read op, extract path, threshold or jev rule) written once by one extra agent turn after add(). That turn runs in the background under the same one-machine-turn-at-a-time lock as ticks (#exclusive; tick() and the plan turn share #busy), so the owner's chat never waits for it. parsePlan is strict: op is one word, args are plain values, rule.field must equal extract, cmp is known. add() also runs one real read to prove the field exists; an unknown field, an unknown op (appOp list) or a value a rule cannot compare means no plan and a plan_note. With mode on each tick reads, extractValue, applyThreshold with the for_checks streak in code, and the status line is built in code (thresholdStatus). The renotify, until and stop code is untouched: the quick verdict feeds the same met/since_alert path. A jev rule calls QuickPort.yesno (decider yesno, state is only {reading, name}) only when fast.json readings is reduced, acts only on p>=0.85 or p<=0.15, otherwise that tick is the agent turn. Shadow mode reads first, acts on the agent turn, and records fast_decision {use monitor, decided rule, outcome shadow, agree}. Three failed reads in a row delete the plan and post one line (#readFailed). Ruled out: running the plan turn inside add() (it would block the owner's chat; ChatWork.settled() exists for tests), and sending read ops to a minion. Watch out: no fleet route carries an app op to a minion (pane_route.ts runPaneOp does snapshot and act only, pane_op_result has no app_op), so plans exist for the main machine only (QuickPort.canRead is isSelf and localPanes().appOp); a minion job keeps a plan_note and agent turns. A signed-in op needs the overlord agent to hold a pane on the app and passes the trust-mode gate, so a failed read just falls back. A job made while mode was off learns its plan lazily on its first tick after mode is turned on. wire_ui_overlord.ts builds the settings reader and the decider itself from stateDir and coreEndpoint (deps.fast overrides in tests), so missions.ts needs no change.
