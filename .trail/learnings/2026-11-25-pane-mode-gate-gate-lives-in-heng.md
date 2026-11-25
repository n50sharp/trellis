---
title: "pane mode gate: gate lives in the driver, operator batch confirms once"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_27fda639
cost: { minutes: 6, tokens: 101546 }
id: l-abb9ab75
scope: repo
status: active
src: agent
---

Decided: ModeDecision gained optional mode (so pane_action carries mode/mode_rule); PaneDriver.setModeGate/modeProbe let PaneActor swap the gate on open panes (PaneController.act refreshes it); the gate runs after the BLOCKED return in actions.ts so blocked stays blocked. allow skips the approval branch, confirm enters it with class none for a reversible act (core app.act accepts none). Operator batch: PaneActor.confirmBatch probes the gate with a made-up act, escalates once (label '<n> steps: ...', digest over the steps) and sets batchOk so wrapper downgrades operator confirms to allow for the batch. Advisor draft: actor.drafted appends pane_action drafted plus one mission_recommendation. Watch out: no tsc in repo, tests run through node strip-types only.
