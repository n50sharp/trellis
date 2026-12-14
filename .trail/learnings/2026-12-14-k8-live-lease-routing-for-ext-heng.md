---
title: K8 live.lease routing for ext- tabs
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_6bd682f1
id: l-5a3c75d6
scope: repo
status: active
src: agent
---

Decided: route live.lease in aux-node/src/panes.ts through withTabs(controller) (and withTabs(null) when CDP is disabled) so overlord canvas take_over/hand_back on ext- tabs hits browserExt.service.applyLease instead of raw LivePaneController.applyLease returning E_NOT_FOUND. Tested via panes.test.ts live.lease ext- test.
