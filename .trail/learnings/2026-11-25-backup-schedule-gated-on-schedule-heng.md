---
title: backup schedule gated on schedule
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_b45278c3
cost: { minutes: 2, tokens: 38855 }
id: l-2ba91e51
scope: repo
status: active
src: agent
---

wireTailOverlord starts createBackupSchedule whenever [backup] schedule is set (default daily 03:00), not on target, since empty target means <state parent>/backup. The T185 stub throws E_UNAVAILABLE; that code is swallowed silently so other overlord tests that count onError stay green. Rules-list test asserts version 2 / sha256:v2 from the replicated policy_applied, not just the node name (fleet.status alone yields that).
