---
title: "Exploring copies the site's saved state and puts it back"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_87fa53c1
cost: { minutes: 2, tokens: 21244 }
id: l-fbd5ed3d
scope: repo
status: active
replaces: l-65e37782
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn_d108j.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/site_state.test.ts
  - aux/packages/mission/src/learn/site_state.ts
  - bench/explore-score/explore-lib.mjs
---

Decided: learn/site_state.ts siteStateKeeper() copies local/session storage and own-host cookies via the pane's page; wire_learn.ts takes it in explorePort.start before the first load, restores at the end of exploreObjectives, in endWatchNow, and around verify's test runs. Restore needs addScriptToEvaluateOnNewDocument + reload: the page saves its memory while being left. Ported from bench/explore-score/explore-lib.mjs; Hermes and pi have nothing for browser state. Ruled out: restoring named keys only (app specific); clearDataForOrigin (clears owner values); getCookies by URL (misses paths). Watch out: add-on tabs cannot be read, owner is told; parent-domain cookies and IndexedDB untouched; a renewed one-use sign-in token goes back to the old one. A 'not put back' skipped entry counts as progress in assist/explore_chat.ts, so wire_learn adds it once per session (toldState). Test fakes must answer Runtime.evaluate and Network.getAllCookies. The copy holds sign-in values: memory only; the reload script must always be removed.
