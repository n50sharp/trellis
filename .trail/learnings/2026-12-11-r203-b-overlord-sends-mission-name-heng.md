---
title: "R203-B: overlord sends mission_name in every task body"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_1bd448b1
id: l-ad091605
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/resume.ts
  - aux/packages/mission/src/plan/work.ts
---

Decided: added missionNameField in aux/packages/mission/src/plan/work.ts (wrapping missionPlainName) and spread it into fanout.ts missionStart create(), work.ts workTaskBody + takeWork clean-up, and resume.ts continueBlocked (optional ContinueParams.mission_name); omitted when plain name equals mission_id so Unnamed mission fallback on the minion still triggers only for truly unnamed missions. Ruled out: editing aux-node/src/missions.ts continueMission (not owned by this card), since resumeBodyOf already preserves body.mission_name from the original dispatched task. Watch out: workTaskBody accepts optional TakeWorkParams.mission_name so direct callers also omit mission_name when it equals mission_id.
