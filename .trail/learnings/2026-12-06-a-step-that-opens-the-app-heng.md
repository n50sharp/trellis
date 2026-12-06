---
title: "A step that opens the app is confirmed by the app's title or address"
author: Heng
date: 2026-12-06
branch: main
id: l-e0610dee
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/steps.ts#appOpenStep"
  - aux/packages/mission/src/runner/run.ts
---

Decided: appOpenStep(spec, app.name) spots a once step whose job is to have the app itself open (the words after open/load/go to name the app or 'app/site/page/address'); it is NOT one when the object is a panel/layer/menu/card/etc. or when the step goes on 'and/then <action verb>'. For such a step #tryStep looks first and, when appShownOnPage finds a page title naming the app (or a title the done-when names) or an address on the app's origin, confirms it with way 'none' (shown as 'already so') and runs no agent turn; check() applies the same rule after a skill/direct/agent try. Why: the planner's done-when listed every panel ('DATA LIBRARY panel...') and a page read of a canvas-drawn app names few, so step 1 never confirmed on the owner's attached God's Eye View tab. Watch out: widening the verb or object regex can confirm real in-app work just because the app is open.
