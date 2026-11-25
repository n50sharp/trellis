---
title: "irreversible pane act: escalate must not park"
author: Heng
date: 2026-11-25
branch: main
id: l-c084537f
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/controller/act.ts
---

Decided: aux/packages/pane/src/controller/act.ts approve() calls escalate with wait_ms 0. Without it the core broker parks the escalate call up to its default 30 s before returning pending, so the waiting pane_action and the lock overlay appeared 30 s late (owner saw nothing; e2e008 S05 second approval timed out). Watch out: any caller that must show a waiting state before the decision passes wait_ms 0 and then polls escalation.status.
