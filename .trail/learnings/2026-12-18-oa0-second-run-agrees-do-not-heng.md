---
title: oa0 second run agrees; do not press buttons by label
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_e32ca467
cost: { minutes: 2, tokens: 30081 }
id: l-0f4210f7
scope: repo
status: active
src: agent
---

Second independent live run on Ryzen 1.3.1 (run-b files) confirmed oa0: 'open app', 'Open app', 'open an app', 'open osiris' all POST /mission/api/assist, answers are model replies (am_ ids), page_action null, Open app form stays hidden (chat_actions.ts pageActionOf :232-238 returns undefined; NOT_AN_APP :107 has 'app'). The model itself opens a stray OSIRIS pane in the connected browser on these lines (twice) and tells the owner to press the hidden Open app button; close strays with POST /mission/api/missions/<id>/close-app {node_id,pane_id}. Watch out: a driver that presses any button with 'Stop' in its label hits the page's #estop (stop.mjs, per-mission stop); select the chat's own control by class, or press nothing. A fresh page load of Overlord Operate takes 30-150 s here; give the driver a long timeout. Not done: the fix (oa1), the minion page live run.
