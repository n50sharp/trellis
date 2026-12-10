---
title: D13 assist-panel liveUntil 150s after plan approval or Start
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_f6c4198f
id: l-5c924e4e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: in aux/packages/mission/static/assist-panel.mjs, added LIVE_HOLD_MS = 150_000 and liveUntil; set liveUntil = Math.max(liveUntil, nowMs() + LIVE_HOLD_MS) when decideApproval succeeds on approve (canvas or node route) and when sendToTask succeeds with resume=true (Start again); updated currentPollIntervalMs() to treat (missionLive || liveUntil > now) as live (livePollMs). Ruled out: changing server live heuristics because D13 is UI-scoped to assist-panel.mjs. Watch out: decideApproval calls pollApprovals() right after deciding, which overwrites missionLive from data.live; keeping liveUntil separate ensures polling stays at livePollMs even when data.live is false.
