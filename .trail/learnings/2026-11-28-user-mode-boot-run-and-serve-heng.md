---
title: User-mode boot run and serve read the user owner-keys path
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_ec1c51e0
cost: { minutes: 2, tokens: 37584 }
id: l-b088ddb4
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/ctl_stage.go
---

trellis-boot run now uses loadOwnerKeysMode(spec, mode==user) so a missing owner-keys.json (core-only user install) does not crashloop the unit/task; system mode still exits 1 (test passes --mode system, since default mode is user). stageOwnerKeys('') in core/cmd/trellisd/ctl_stage.go falls back to the user layout OwnerKeysPath when the system path is absent, so aux probation can confirm on a user install. Watch out: a host with both installs prefers the system file.
