---
title: "a mission step that only posts in the chat is confirmed by the agent's reply"
author: Heng
date: 2026-12-06
branch: main
id: l-5999306d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps.ts
---

Decided: runner/steps.ts chatOnlyStep marks a once step whose job is to post the result, a summary or a report in the chat; run.ts #tryStep skips skill/direct for it and confirms it when the agent's reply has real text, instead of reading the app page. Why: the Changi run (v1.0.8, 6 Dec) tracked TGW684 for the full 10 minutes, then step 7 'Post the result in the chat' could never show on God's Eye View's page, retried, and the mission never ended or wrote its end report. Watch out: the regex only takes post/write/report/say/summarise ... in/to the chat, or an instruction that starts with posting the result/summary/report; app steps that mention an in-app 'AI chat' panel do not match (tested).
