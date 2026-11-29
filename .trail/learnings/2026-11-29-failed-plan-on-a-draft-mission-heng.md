---
title: Failed plan on a draft mission is now fixed (replaces the not-fixed note)
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_ea82de4f
cost: { minutes: 1, tokens: 1416 }
id: l-00b05731
scope: repo
status: active
replaces: l-3a3b0704
src: agent
touches:
  - schema/v1/events.json
  - core/internal/events/events.go
---

Supersedes l-3a3b0704: planMission no longer calls block(); plan/turn.ts fail() keeps the mission draft, writes mission_updated{plan_error} and posts the reason in the mission chat. block() is gone. mission_updated now documents plan_error in schema/v1/events.json and core/internal/events/events.go.
