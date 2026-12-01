---
title: "R84: single Watch/Learn button and unified review card"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_8c20e830
id: l-c230b630
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
---

Decided: Replaced Watch me (.learn-toggle) and Learn API (.learn-api-toggle) in aux/packages/mission/static/learn.mjs (mountLearn) with one Watch/Learn button (.learn-toggle). Clicking Watch/Learn starts both POST /mission/api/learn/start and POST /mission/api/learn/api/start on the same pane_id in parallel via Promise.allSettled; if one fails (e.g. no data-call capture), the other stays active with a plain note. Stop posts both /learn/<id>/stop (save:true) and /learn/api/stop and opens ONE .learn-review-card with Steps (keep/drop/rename via /learn/skills/<id>/rename or DELETE on Save) and Data calls (/assist/learn-review) under one sticky Save footer. Ruled out: passing save:false on Stop for steps, because LearnService.stop discards the recording and has no separate /save endpoint. Watch out: operate.test.mjs:2393 and minion-operate.test.mjs:982-983 still assert the old Watch me / Learn API labels and .learn-api-toggle selector and are outside this card's owns: list.
