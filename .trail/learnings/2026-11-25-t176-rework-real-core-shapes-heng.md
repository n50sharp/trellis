---
title: "T176 rework: real core shapes"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_373c0d03
cost: { minutes: 2, tokens: 52377 }
id: l-6144b4a7
scope: repo
status: active
src: agent
---

Supersedes the earlier T176 shapes: a minion's fleet.status has no versions and an overlord's has no node_id or arch. update.ts resume() reads core.hello core_version; rollout.ts nodeList() takes self and its core version from core.hello and, without an arch, uses the only arch released for the os else amd64. intake.assign() returns refused while paused (no claim); overlord redelivers. Watch out: tests must not inject fields the core never returns.
