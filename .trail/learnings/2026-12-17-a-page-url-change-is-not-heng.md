---
title: "A page URL change is not a reload: e2e A2 counts new documents"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_4765ca8a
cost: { minutes: 29, tokens: 189578 }
id: l-ce7d9b68
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/web/routes.test.ts
  - aux/packages/mission/static/operate.test.mjs
  - docs/97-v131-a2-overlord-navigation.md
  - aux/packages/mission/static/tabs.mjs
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/static/operate-reset.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate-drawer.mjs
---

## Decided
The Operation page does not reload itself. Its one self-made URL change is the drawer's open tab: aux/packages/mission/static/tabs.mjs:124 writes location.hash = '#tab=alerts', reached from operate.mjs:797 refresh -> operate.mjs:758 selectMission -> operate-drawer.mjs:73 mountTabs, once, when the first refresh finishes (1-6 s after load on the Ryzen Overlord). That is intended (tabs.test.mjs:43), so no page code changed. The pin is the 'A2:' test in aux/packages/mission/static/operate.test.mjs:4209: no navigate, no reload, exactly one location write across refresh, feed and timers.
Check A2 in ~/trellis-demo/e2e-effibit01.py (outside this repo, a2_watch) now counts main-frame document requests that are not redirect hops, and prints same-document URL changes in its line. Report: docs/97-v131-a2-overlord-navigation.md.

## Tried and ruled out
The flow 302s (aux/packages/mission/src/web/routes.ts:401-424) and the navigate helpers (operate.mjs:304, page-kit.mjs:28): not on the captured stack and no document request after load. The failing runs did not have A3 or A5 in front of A2, so it was not a navigation minutes after load: the window opened about 5 s after load and a slow first refresh landed in it.

## Watch out
Playwright fires framenavigated for a hash change and for pushState, so counting it counts URL changes, not reloads. Sync Playwright also delivers events only inside its own calls: with time.sleep as the wait, a real reload in the last 90 s of A2 passed. Wait with page.wait_for_timeout.
Not done: tabs.mjs:124 pushes a history entry (location.hash =), so the first Back press on the Operation page only drops the hash; left as is, outside the card.
