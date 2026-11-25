---
title: Mission steer goes straight to the running turn and is ledgered on receipt
author: Heng
date: 2026-11-25
branch: main
id: l-7f7f007b
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/t080.test.ts
  - aux/packages/mission/src/runner/run.test.ts
  - aux/packages/mission/src/runner/run.ts
---

Decided: MissionRunner.steer (aux mission/src/runner/run.ts) forwards a running mission task's steer at once through the inner agents port's steerTurn (captured in agents(); run.agent/run.session_id set in #runMission) instead of waiting for io.step after the tool batch; falls back to run.steers when there is no steerTurn. agent-runtime loop.ts steerTurn appends the kind steer event on receipt when a turn is active and keeps the receipt on the queue item; injectSteers ingests with that receipt (no second steer event). Why: e2e009 S5 waits for the steer event while the turn's model call is held -> deadlock when the steer was only ledgered at injection. Watch out: t080 'turn.steer for a running turn reaches its next model call' is timing-flaky before this change too (first fake call can finish before the steer lands).
