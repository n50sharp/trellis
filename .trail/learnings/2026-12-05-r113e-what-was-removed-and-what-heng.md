---
title: "R113e: what was removed and what was kept on purpose"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_94e0af36
cost: { minutes: 12, tokens: 116862 }
id: l-7b1c39c6
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/handover.ts
  - aux/packages/aux-node/src/handover.test.ts
  - aux/packages/mission/src/web/routes.ts
---

Decided: removed HandoverTimer (aux-node/src/handover.ts; the daily/weekly handover runs only through registerHandoverJobs on the node Scheduler, wired in api.ts), the voice endpointing benchmark (mission/src/voice/endpointing.ts + test), and the dead exports MISSION_PLAN_TOOL, nodeLearnVocab, hasChange, endWords, SESSION_TTL_MS, learnReviewMessages, FINDING_TOOL_SPEC; createOperateContext and applyVocab only lost their index re-export (their own tests still import them from the file). handover.test.ts now drives registerHandoverJobs with a hand-moved fake clock and a real Scheduler (test-local CronHandover class), so the daily, Monday week-after-day, missed-run and error-isolation tests survive the timer. Ruled out (kept, found in use): item 12, the GET /mission/api/leftovers and POST /mission/api/leftovers/clean routes in mission/src/web/routes.ts, because aux-node/src/cleanup_wiring.test.ts and cleanup_remote_wiring.test.ts call them over HTTP to prove the clean-up service is wired (those files are outside this card's owns); and the tts flag of the voice ready frame and /voice/status (mission/src/voice/assets.ts, protocol.ts, server.ts), because aux-node/src/wire_voice.test.ts pins tts:true in both. Watch out: to remove those two later, move those aux-node tests to the bus handlers cleanup.list/cleanup.clean and to a ready frame without tts first. static/voice.mjs:13 still has a comment naming the deleted endpointing.ts (static/ was not in owns). The worktree has no node_modules; run tests via ryzen-test.sh.
