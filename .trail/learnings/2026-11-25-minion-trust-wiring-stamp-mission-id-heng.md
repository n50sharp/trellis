---
title: "minion trust wiring: stamp mission_id and string task body"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_67e72f97
cost: { minutes: 1, tokens: 30935 }
id: l-097c21ab
scope: repo
status: active
replaces: l-21fb960d
src: agent
---

wire_trust_minion.ts keys modes by ActInfo.mission_id; PaneActor (pane act.ts) now fills mission_id/task_id from the pane stamp, so real acts reach the gate stamped. The task.assign body arrives as a JSON string (mission fanout JSON.stringify, queue stores TEXT, send passes as is), so the handler JSON.parses a string body before seeding; tests emit a string body. fleet.test.ts subscription kinds include mission.mode.
