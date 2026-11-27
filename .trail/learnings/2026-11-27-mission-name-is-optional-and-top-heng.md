---
title: Mission name is optional and top-level
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_c0355e38
cost: { minutes: 4, tokens: 62338 }
id: l-6b36aa66
scope: repo
status: active
src: agent
---

Decided: name sits beside text on mission.create / POST /mission/api/missions and in the mission_created payload (events.go PayloadFields, events.json), not inside fields. Validation lives in Missions.create (store/api.ts, MISSION_NAME_MAX 80) and parseCreateInput (web/routes.ts); blank is omitted. missions.name TEXT column added in DERIVED_SQL plus the ALTER list in MissionStore constructor; toMission leaves name off when null so old missions load unchanged. mission_id is never derived from it; duplicates allowed. Watch out: the web service adapter that maps CreateMissionInput to Missions.create (outside this card's owns) must forward input.name, and the UI card must read it. A fresh worktree needs 'pnpm install --offline --frozen-lockfile' in aux/ before mission tests run.
