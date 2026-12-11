---
title: "R205-E MissionSession warm, rollover at 0.6/3 compactions, and end guard"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_e5083736
id: l-741ace22
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/mission_session.ts
---

Decided: MissionSession (aux/packages/mission/src/runner/mission_session.ts) exposes warm(agent?) reusing assist/assist.ts warmedSessions/triggerWarm per-segment dedup and non-blocking onError logging; brief(text, usage?) checks ROLLOVER_USAGE_RATIO (0.6, strictly > 0.6) and ROLLOVER_COMPACTIONS (3, >= 3) synchronously when deps are sync or via pendingBrief awaited in step() when async, advancing segment id from mission:<id> to mission:<id>:<n+1> and seeding preface() with a <= 40-line results digest from recordResult(). end(mission_id) marks the MissionSession instance ended so step/talk/steer/brief refuse turns and warm returns false, while still deleting from the active map so of(mission_id) creates a fresh session on R122 rerun (preserving r205a_one_session.test.ts:219). Ruled out: returning an existing ended instance from of(mission_id), which breaks r205a rerun semantics; editing unowned run.ts, types.ts, context_meter.ts, missions.ts, or wire_turns.ts. Watch out: live-path wiring still needs those unowned files because run.ts #turnOf spreads req.session_id (mission:<id>) instead of session.id, hook/#openRun does not call session.warm(), and context_meter.ts ignores compaction bus events.
