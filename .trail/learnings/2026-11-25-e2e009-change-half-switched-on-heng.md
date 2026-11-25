---
title: e2e009 change half switched on
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_576f7051
cost: { minutes: 4, tokens: 84683 }
id: l-99908c33
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/change_half_test.go
  - core/e2e/e2e009/mission_test.go
  - core/e2e/e2e009/scenarios_test.go
  - core/e2e/e2e009/upstream_test.go
  - aux/packages/skills/src/driver.ts
---

Decided: build task is detected in missionScript.reply by the text 'build the change that closes this gap' (it carries no E9 marker, so Marker is empty); buildReply picks the step by len(req.ToolResults). Driver skill name = driver-<app_id>. Change half default ON, TRELLIS_E2E_CHANGE_HALF=0 skips. Windows lane has no full rig (only coordinator+minion), so TestWinLane_ChangeHalf only checks the skill dir if TRELLIS_E2E_WIN_SKILLS_DIR and TRELLIS_E2E_DRIVER_SKILL are set. Watch out: skillPresentOn uses find under /var/lib /root /home /opt /etc for */skills/<name>/SKILL.md since the minion skills dir path is not fixed in the rig.
