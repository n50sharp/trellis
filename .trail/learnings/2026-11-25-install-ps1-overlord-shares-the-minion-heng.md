---
title: install.ps1 -Overlord shares the minion path
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_31ffcae8
cost: { minutes: 11, tokens: 77868 }
id: l-aef86e52
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.ps1
---

Decided: -Overlord is a branch inside Install-Trellis (no copied functions): synthetic $j, SHA256SUMS hashed locally, role set overlord before the service is registered, whole -From dist copied to ProgramData\Trellis\get, aux-* staged with 'trellisd ctl stage --bundle F --sig F.sig' then 'trellisd setup'. Watch out: ctl stage flags are a guess (T178 stub in this tree); fix install.ps1 if T178 chose others. setup.go: setupHint/setupDataDir carry the Windows wording.
