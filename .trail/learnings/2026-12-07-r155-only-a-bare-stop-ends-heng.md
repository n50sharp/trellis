---
title: "R155: only a bare Stop ends a mission, and only from the mission's own page"
author: Heng
date: 2026-12-07
branch: v1013-r155
id: l-cc0a4ef6
scope: repo
status: active
replaces: l-7d1d622a
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#endMissionOnStop"
  - aux/packages/mission/src/assist/api.ts
---

endMissionOnStop (assist/assist.ts) must test ENDS_MISSION_RE (stop, stop it, stop/end/cancel/abort the mission: the words of chat/api.ts BARE_STOP_RE and STOP_MISSION_RE), never STOP_RE: STOP_RE was written for watch jobs and also matches cancel, end, quit, stop watching, cancel the job, and ending a mission is irreversible (failed, every task cancelled). Second rule: handleAssist (assist/api.ts) fills mission_id from the node's Operate selection for any message with  (R50, so a job given to a machine is that mission's work); that fill is flagged mission_implicit unless the screen is browser or operate or the body named the mission, and endMissionOnStop does nothing for it, so a Stop typed on the Team page to a machine never ends the mission selected on the Operate page. Ruled out: dropping the selection fill (R50 jobs given from the side panel rely on it); keeping STOP_RE and listing exclusions. Watch out: the earlier R155 learning (-heng-2) described the Stop entry point with STOP_RE; ENDS_MISSION_RE replaces that; the watch-job Stop path still uses STOP_RE and still wins first. Regression tests: assist/r155_f5_f6_stop_words.test.ts (the ChiefEngineer repros R155-a and R155-b plus the positive words).
