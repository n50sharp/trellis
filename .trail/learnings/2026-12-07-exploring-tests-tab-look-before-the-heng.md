---
title: "Exploring tests: tab look before the card, no hung waits"
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_13f3b8df
cost: { minutes: 12, tokens: 194914 }
id: l-c2f9cd8d
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_d78.test.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/assist/explore_chat.test.ts
  - aux/packages/aux-node/src/wire_learn_hold.test.ts
---

Decided: the check that an app can be captured BEFORE the approval card is a quick look (ApiLearnPorts.probe, wire_learn askTab/probeTab: the add-on's own page read), not opening the capture itself: the existing add-on and own-pane tests (r79_ext_learn, wire_learn 'Learn API: a denied card records nothing') require that nothing is listened to and no learn_api_start is sent before the owner's yes. ApiLearnService.start without a probe port still opens the capture first (RX-A repro). A look that fails within probeGraceMs (750 ms) asks no card and says why; one that has not answered by then lets the card go up and withdraws it if the look fails later (lateFail raced against the decision). An add-on without snapshot (R106 fake) is not looked at. startRec registers its watchApprovals entry BEFORE the look, else a data-call start asked at the same moment asks its own second card and hangs (wire_learn_hold). Item 6 had a second path: the pre-sweep surface.save(w.app.name) in wire_learn's sweep cut the agent's leftover steps as 'Shop: Shop'; it is service.drop now. Tried and ruled out: capture-first for every path (breaks r79 and the denied-card test; those test files are not this card's). Watch out: explore_chat's half-time wait for the cancelled turn uses deps.setTimer; a test fake whose cancel never ends the turn waits forever on a fake clock: fake cancels must end the turn.
