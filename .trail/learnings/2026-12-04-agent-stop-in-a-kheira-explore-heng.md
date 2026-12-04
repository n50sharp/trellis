---
title: Agent stop in a Kheira explore answers ok; explore url opens its own pane
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_c6af00c7
cost: { minutes: 6, tokens: 136439 }
id: l-776adebb
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/explore_chat_d93.test.ts
  - aux/packages/aux-node/src/wire_learn_d93.test.ts
---

Decided: (a) the agent's app_learn stop on a Kheira explore (wire_learn.ts handler, w.kheira && w.explore branch, R110b) returned a SHORT answer (stopped, saved, watch, message) while the app_learn tool (tools/src/app_learn.ts) reads r.endpoints.slice and r.session.calls, so the agent saw an internal error (E_INTERNAL: Cannot read properties of undefined) even though the session was fine and the sweep ran; nothing was logged. The branch now returns the same shape as an ended session (session, reason, endpoints [], linked, capture null) plus its short fields, the tool tolerates a missing endpoints/session, and the handler is wrapped (handler -> handlerRun) so any error is written as one JSON line to the aux log (LearnWiringOptions.log, default stderr) with action, agent, pane and cause, then rethrown. (b) 'explore <url>': createExploreChat (assist/explore_chat.ts) now takes the address from the owner's words (extractExploreUrl: http(s) url, www.x, or a bare name with a common ending), calls the new optional ExploreSessionPort.open, and explores THAT pane; the approval card names it because startWatch names the app from the pane. wire_learn.ts explorePort.open validates with validateAppUrl and opens through ctl.open with the owner_open_app stamp and trellisOnly (the same as Open app, and the D78 pane_open guard lets it through). Only a sentence with no address and no app name falls back to the attached tab / canvas pane. Ruled out: opening through the agent's own pane_open (refused while exploring); reusing an already open pane of the same site (the owner said explore the url, so a new pane); a silent fallback to the attached tab when the port cannot open (now a plain line saying so). Watch out: the opened pane stays open after exploring, like Open app; the add-on tab is not used for a url (it opens in Trellis's own browser); bare-name matching only knows common endings (com org net io dev app edu gov co ai me info local lan test), anything else needs http(s)://. Tests: wire_learn_d93.test.ts (real wiring + the real app_learn tool), explore_chat_d93.test.ts, app_learn_d93.test.ts.
