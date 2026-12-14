---
title: K4 stopped mission Continue and Stop button sync
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_2cfdda62
id: l-e846fa23
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/src/store/states.ts
---

Decided: store missions.state_reason in aux/packages/mission/src/store/store.ts and classify stopped runs with isStoppedReason() in aux/packages/mission/src/store/states.ts; keep MISSION_TRANSITIONS.failed as [draft] and allow failed -> running only in MissionProjection.change() (projection.ts) when isStoppedReason holds. blockOf() (resume.ts) and blockFor()/withBlock()/stepOfTask() (overlord_judge.ts) synthesize the resumable block + stopped flag for stopped missions so continueMission() (overlord_web.ts) reuses POST /mission/api/<id>/continue for both remote minions and n-local. operate-startbar.mjs offers Continue for stopped missions, keeps New mission for really failed missions, sets canStop:true for all blocked cases (approval, question, missing block), and sets picker.dataset.missionId. stop.mjs clears mission-only stop when reopening to running/blocked and emits kheira:mission-stopped; operate.mjs mounts stopHandle at boot under 1000 lines (N32), syncs setMission(), and reloads on kheira:chat-needs-you / kheira:mission-stopped. Ruled out: global failed -> running in MISSION_TRANSITIONS (breaks store.test.ts/rerun.test.ts and reopens failed missions on late events); removing APPROVAL_REFUSAL in stopMission() (breaks r87_resume.test.ts 409 contract); adding #stop-mission-btn (R198). Watch out: stopMission() must reject mission.state !== blocked before reading blockFor(mission) because blockFor now returns a block for stopped missions.
