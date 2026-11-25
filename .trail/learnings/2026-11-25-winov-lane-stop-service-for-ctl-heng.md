---
title: "winov lane: stop service for ctl, raise own escalation, attach guard"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_660204df
cost: { minutes: 1, tokens: 53787 }
id: l-ccbd5848
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e007/winov_test.go
---

T188 rework: ctl rollback/restore need the TrellisBoot service stopped (Windows ledger lock, handleWinOvRun stop_service). escalation_answered raises its own via handleWinOvEscalate. e2e006 cleanupAll now skips svc-attached nodes like e2e007. e2e-winov.sh needs sudo. Minion stays a local trellisd, not LXD.
