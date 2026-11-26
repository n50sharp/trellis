---
title: "closeForTask also closes panes the agent opened itself in the task's turn"
author: Heng
date: 2026-11-26
branch: acloop
id: l-80119f31
scope: repo
status: active
src: agent
touches:
  - "aux/packages/pane/src/controller/pane.ts#PaneController"
---

decided: PaneController.closeForTask closes the task-stamped panes AND any unstamped, non-owner pane of the same agent+session as a stamped one (the agent's own pane_open during the mission turn), because the live check left one pane open after every mission. ruled out: closing every pane of the agent, because that would kill owner_open_app panes and other tasks' panes; stamping inside pane_open, because the tool has no task context. watch out: owner_open_app panes and panes of other sessions, agents or tasks must stay; the test 'closeForTask also closes a pane the agent opened itself' pins it.
