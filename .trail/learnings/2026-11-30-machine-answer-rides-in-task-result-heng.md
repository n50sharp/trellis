---
title: Machine answer rides in task.result text (blob stays on the minion)
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_0787a336
cost: { minutes: 7, tokens: 68053 }
id: l-af9f0372
scope: repo
status: active
replaces: l-c3e86142
src: agent
---

Decided: D39's full answer reaches the overlord chat because MissionRunner (runner/run.ts) remembers the final answer in storeResult() (answerOf() unwraps the {summary} JSON, capped 60k) and sender() adds it as task.result.text; wire_ui_overlord taskEnded() prefers p.text and only falls back to blob.get(result_ref) for a result without text. Why: the result blob is written only to the MINION's own core (missions.ts storeBlob), nothing ships it to the overlord, so blob.get on the overlord answered E_NOT_FOUND on a real remote machine and the chat showed 'effibit01: Done.'. Ruled out: editing fleet/minion report.ts or fleet.send_object (not owned by this card). Earlier tests hid this by stubbing blob.get on the overlord core; the new test makes blob.get throw and asserts it is never asked. Still true from the replaced note: a hand-off to the overlord's own node is read from the ledger (selfTasks/pollSelf, selfPollMs); evidenceNote is skipped after a successful hand-off with no pane step; missionBrief in operate context; PLAIN_REPLY in assist/runner/work prompts and withPlainRule on machine turns. Watch out: planner messages (plan/turn.ts) still lack the plain-reply rule and need a follow-up card; the canvas 'stream framing' and aux-node missions D32 tests are timing-flaky under the full accept run (pass alone).
