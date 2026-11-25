---
title: term.run forbid unreachable in trellisd test
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_35e9a59c
cost: { minutes: 1, tokens: 42772 }
id: l-d62517bc
scope: repo
status: active
src: agent
---

term.Run looks up the agent (/etc/passwd trellis-a-*) before policy, so the forbid path through serve needs root or a main.go seam for term accounts. ui_wiring_test.go proves routing only; forbid stays in internal/term TestForbidRunsNothing.
