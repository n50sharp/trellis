---
title: minion trust wiring needs act.mission_id
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_67e72f97
cost: { minutes: 3, tokens: 56170 }
id: l-21fb960d
scope: repo
status: active
src: agent
---

wire_trust_minion.ts keys modes by ActInfo.mission_id. pane driver (actions.ts ~784) does not fill mission_id from the pane stamp, so a real pane act reaches the gate unstamped and gets no mode until the pane package sets it (one line). fleet.test.ts asserts the exact subscribe kind list and now needs mission.mode added (not owned by T163).
