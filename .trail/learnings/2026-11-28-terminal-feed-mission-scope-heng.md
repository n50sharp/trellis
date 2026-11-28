---
title: Terminal feed mission scope
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_01b932e4
cost: { minutes: 4, tokens: 63628 }
id: l-e1c83624
scope: repo
status: active
src: agent
---

Rework: terminal.mjs loadCalls now sends ?mission from opts.missionId when getMission is absent (Operation page passes only missionId). toolfeed.list matches mission by session_id substring, by payload.mission_id learned in ingest, or by deps.missionOf(session). Mission task turns use generated session ids, so exact scoping needs loop.ts to put mission_id in tool_call payload (not in this card's owns) or wiring missionOf from the runner. Minion page terminal needs minion_pages.ts PAGES + minion-operate.html/.mjs, also not owned.
