---
title: K11 mission_id on controller panes
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_1cd3608d
id: l-bbe4e08c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/panes.ts
---

Decided to attach mission_id in createAddonLink list() (aux/packages/aux-node/src/panes.ts) using missionOfAgent(r.agent_id) when source is mission_task or opened_by is mission. Ruled out relying on session_id in PaneInfo because controller.list() (pane/src/controller/pane.ts) does not emit session_id or mission_id. Watch out: real mission_task PaneInfo rows have opened_by: '' and source: 'mission_task'.
