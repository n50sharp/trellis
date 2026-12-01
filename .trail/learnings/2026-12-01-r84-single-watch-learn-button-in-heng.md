---
title: R84 single Watch/Learn button in browser-ext sidepanel
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7d5dac99
id: l-f8174525
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/sidepanel.html
---

Decided: replaced #rec-btn (Watch me) and #api-btn (Learn API) in aux/packages/browser-ext/static/sidepanel.html and src/sidepanel.ts with one #watch-learn-btn ('Watch/Learn' / 'Stop'), one #rec-name-input, and one #learn-timer. Orchestrated startWatchLearn, stopWatchLearn, formatWatchLearnTimer, and isLearnCapReached in src/sidepanel_api.ts so clicking Watch/Learn starts both startLearnRec and startLearnApi via Promise.allSettled (keeping the surviving capture and showing the failure message if one fails), Stop stops both active captures, and the 1s poll stops both when the 10-min cap is reached. Ruled out: keeping separate rec/api start/stop buttons or timers. Watch out: test/learn_ext.test.ts previously asserted #rec-btn and #api-btn; updated to #watch-learn-btn and #learn-timer, with full R84 tests in test/r84.test.ts.
