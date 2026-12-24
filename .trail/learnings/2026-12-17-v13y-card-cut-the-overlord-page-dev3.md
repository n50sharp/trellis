---
title: "v13y card cut: the overlord page must not navigate on its own (A2)"
author: dev3
date: 2026-12-17
branch: main
id: l-bf829599
scope: repo
status: active
src: agent
---

Card t_4765ca8a (key v13y, lane t3-claude, 1.3.1 batch). Cut by dev3 (Scrum Master) from the 17 Dec e2e on effibit01.

Decided: A2's reload count is untrusted until the navigation is named. e2e-effibit01.py L226/L230 count every playwright framenavigated on the main frame -- same-document URL/hash changes included -- and the count window (L252) opens after A5 and A3, i.e. 2-5 min after load, while run.log L30/L43 show 1 navigation with requests/s flat at 0.68/0.68 and 0.68/0.71 and no 'slow to answer' note. So the card orders a 180 s instrumented probe on http://trellis-overlord-ryzen:4443/mission/ FIRST (framenavigated + document marker, pushState/replaceState stacks, document requests, console) before any fix, then a decision: real reload (fix the page so it does not navigate on its own) or same-document URL update (only then narrow A2 to real document navigations, and say which in the report).

Watch out: /mission/ is a 302 to the flow page (aux/packages/mission/src/web/routes.ts L401-414, FLOW_PAGES L52-58) and operate.html forwards before Finish (L416-424), so a reload can be the page re-requesting a page it is not allowed on; the client's own navigation is operate.mjs L304 (navigate = location.assign) driven from the menu/reset controllers L600-601 and page-kit.mjs L28-29. A2 had never run before (its first attempt died with 'No module named playwright'), so there is no baseline to compare against.

Ruled out: widening A2 to 'any navigation is fine'; the minion page (0 navigations both runs) and the A3/A4/A5 checks are out of scope.

Card source: scripts/v131_nav_card.py (untracked, same pattern as v131_changi_card.py). Registered in ~/trellis-demo/.deploy/1.2.0/cards.txt as 't_4765ca8a v13y'; subscribed to telegram <telegram group> thread 27249, notify+wake.
