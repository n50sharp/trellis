---
title: Mission runner closes task panes on done as well as blocked
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_fc4168fa
cost: { minutes: 1, tokens: 35951 }
id: l-fb5067d6
scope: repo
status: active
src: agent
---

Decided: MissionRunner.sender() now calls #closeCanvas on task.result (done) too, not only task.blocked, so paneAppHost.close (host panes + PaneController.closeForTask for agent pane_open panes) runs at every task end; owner_open_app panes stay untouched. Replaces the earlier 'canvas stays open after a good end' behaviour; run.test.ts asserts closed==[pane-1] on done. Watch out: any new terminal task kind must also go through that close.
