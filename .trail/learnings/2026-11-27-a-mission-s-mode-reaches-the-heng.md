---
title: "A mission's mode reaches the main machine through the core hello id, and an agent-opened pane inherits the task stamp"
author: Heng
date: 2026-11-27
id: l-5bbf2284
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/controller/pane.ts
---

decided: wire_trust_overlord isSelf finds this node's id like fleet.ts selfId (fleet.status node_id, else core hello), because live on 0.9.17-ui fleet.status carried no node_id so the Operator mode push for the main machine never reached its own pane gate and every act logged mode_rule no_mode. PaneController.open gives a pane the agent opens itself the stamp (task_id, mission_id) of the task running in the same agent and session, so the gate finds the mission's mode for it too, and closeForTask closes it by stamp; the taskSessions entry ends with the task. ruled out: inheriting by agent only, because an owner chat pane of the same agent would then take a mission's mode. watch out: owner_open_app panes never inherit; the session ids of the runner pane and the agent's pane_open must be equal (checked live in the ryzen run, tests fakeCore only).
