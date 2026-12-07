---
title: "A shared skill's hidden test pane opens for the node's own agent, not 'overlord'"
author: Heng
date: 2026-12-07
branch: v1012-r150
id: l-acd17223
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/wire_learn.ts#createLearnWiring"
  - "aux/packages/aux-node/src/fleet.ts#nodePaneAgent"
  - aux/packages/aux-node/src/wire_services.ts
---

decided: createLearnWiring's openTestPane (R142a hidden pane for an arrival test) picks the agent as: an agent already holding a pane here, else LearnWiringOptions.defaultAgent (wire_services passes fleet.ts nodePaneAgent: 'overlord' only if that agent exists on this node, else [fleet] agent, else the first listed agent = the same default startMinion/nodeDefaultAgent uses), else 'overlord' as last resort. Why: core's validatePane/findAgent refuses a pane for an agent account that does not exist (E_NOT_FOUND); a minion's accounts are e.g. 'coder', so the old hard-coded 'overlord' never opened and 17/17 shared God's Eye View skills on effibit01 stayed 'untested here: app not open' (R150). ruled out: opening the pane for kheira-skill-test (core refuses it, v1.0.12 item 7); opening a hidden pane when the app is open nowhere (testPane returns {} unless a Kheira pane or the owner's attached tab shows the app: a shared skill's origin, e.g. Ryzen's 127.0.0.1:42003, is not trusted to be the same app on another machine, and R142 test 'no Kheira pane and no tab still waits' pins it). watch out: any new place that opens a pane on a node for 'a default agent' must take nodePaneAgent/nodeDefaultAgent, never the literal 'overlord' (wire_learn.ts explore open() still falls back to it when the caller passes no agent). A test fake that accepts 'overlord' hides this bug: wire_learn_arrival.test.ts machine({agents:['coder']}) accepts only the listed accounts.
