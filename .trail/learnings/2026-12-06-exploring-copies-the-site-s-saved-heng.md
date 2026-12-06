---
title: "Exploring copies the site's saved state and puts it back"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_87fa53c1
cost: { minutes: 14, tokens: 151667 }
id: l-65e37782
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/site_state.test.ts
  - aux/packages/mission/src/learn/site_state.ts
  - bench/explore-score/explore-lib.mjs
  - aux/packages/mission/src/learn/appwide.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - bench/explore-score/run-explore.mjs
  - aux/packages/mission/src/learn/objective.ts
---

Decided (D108j): learn/site_state.ts siteStateKeeper() copies local storage, session storage and the cookies of the app's own host through the pane's page session; aux-node/wire_learn.ts takes the copy in explorePort.start before loadStartView, and puts it back in exploreObjectives (ObjectiveSurface.savedState), in endWatchNow (every way a session ends) and before and after the test runs in explorePort.verify. wireExploreReach gives the bench's non-agent pass the same keeper. Putting back = write, then Page.addScriptToEvaluateOnNewDocument + reload (the old page saves what it holds in memory while being left, which undid a plain write), remove the script, write once more, read back. Only the first keep() reads, so a later one can never copy what exploring changed; with no copy nothing is written (never clear the owner's values) and the closing message says so. Reuse: ported bench/explore-score/explore-lib.mjs readSiteStorage/writeSiteStorage/storageChanges; Hermes tools/agent (checkpoints restore files, tools/session_search_tool.py storage_state is its own database) and pi dist have nothing for browser saved state. Ruled out: putting back only the keys D108e knows (panel and layer keys are app specific); Storage.clearDataForOrigin then rewrite (clears the owner's values and databases); Network.getCookies by URL (misses cookies of other paths). Watch out: add-on tabs (isExt) have no way to read saved state (the add-on has no such message), so they are NOT put back and the owner is told; parent-domain cookies and IndexedDB are left alone; a sign-in token the app renewed while exploring goes back to the old value, which can sign the owner out on apps with one-use tokens; the copy holds sign-in values, keep it in memory only. The reload script must always be removed or it would undo the owner's later changes.
