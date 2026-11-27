---
title: "The main machine's pane controller gets the same trust-mode gate as a minion's"
author: Heng
date: 2026-11-27
id: l-6ae996ed
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_minion.ts
---

decided: fleet.ts startOverlord installs wireTrustMinion (local: true) on the overlord pane controller when it hosts steps itself, because the live check on 0.9.16-ui showed every click on the main machine ran unasked in Operator mode (only a minion ever called setModeGate). The mode reaches it two ways: selfSend feeds the task body of each step to feedLocalMode (task.assign), and wire_trust_overlord push sends mission.mode to the node's own gate through feedLocalMode when the target is this node (canWork also accepts it), since a node gets no fleet message from itself. ruled out: a second gate implementation for the overlord, because wireTrustMinion already resolves mode and SOP allow lists. watch out: feedLocalMode is process wide and only wireTrustMinion with local: true listens; test 'overlord installs the trust-mode gate' in fleet.test.ts pins it.
