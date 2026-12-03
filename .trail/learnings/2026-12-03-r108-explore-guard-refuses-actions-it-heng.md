---
title: R108 explore guard refuses actions it cannot match on the current page
author: Heng
date: 2026-12-03
branch: main
id: l-79ae03c2
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/explore.test.ts
  - aux/packages/mission/src/learn/explore.ts
---

Decided: exploreCheck one() (aux/packages/mission/src/learn/explore.ts) refuses a click/select whose target is not on the fresh snapshot (stale ref from an earlier page, a point with nothing under it, text that matches nothing). Why: the pane driver's stale-ref heal can match an old ref by role+name to a different element (e.g. Delete), so an unchecked action could do something real. Ruled out: letting it through when the name is not risky (the name is unknown when the ref is stale). Watch out: the agent must snapshot again after each navigation while exploring; the refusal text tells it so. Test: explore.test.ts 'stale refs are never healed into a click'.
