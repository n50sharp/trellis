---
title: Trust-mode confirmations park for a human despite policy permit
author: Heng
date: 2026-11-25
branch: main
id: l-2ee7d498
scope: repo
status: active
src: agent
touches:
  - core/internal/broker/appact.go
  - core/internal/broker/service.go
  - aux/packages/pane/src/controller/act.ts
---

Decided: app.act args gain confirm (broker AppActArgs.Confirm, modeConfirm in service.Escalate skips the Permit branch so the request parks, writes approval_requested and waits for a human). PaneActor sets StepCtx.modeConfirm when the ModeGate decision is confirm (and for the Operator batch probe) and sends args.confirm=true. Why: the mode gate escalates reversible acts with class none, and policy/default.cedar permit-agent-app-act-safe permits class none, so every Operator/Supervisor-fallback confirmation was approved by policy at once (live e2e009 M2: escalation events, no approval_requested, no order card). plan.md's 'class none needs no core change' was wrong. Ruled out: a fake irreversible class (lies in the audit) or a policy edit (the policy cannot tell a mode confirmation from a safe act without a new attribute anyway). Watch out: strict decode, so an old core refuses confirm; minion and overlord must run the same release.
