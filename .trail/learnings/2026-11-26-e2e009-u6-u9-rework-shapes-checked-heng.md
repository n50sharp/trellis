---
title: "e2e009 U6-U9 rework: shapes checked against main"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_c59eda7b
cost: { minutes: 2, tokens: 66715 }
id: l-2c18738e
scope: repo
status: active
replaces: l-2a82861a
src: agent
touches:
  - core/e2e/e2e009/ui_setup_test.go
---

Rework: the first version guessed endpoint shapes from the card; they were checkable on main (welcome/api.ts, welcome/flow.ts, minionui/ui.ts, aux-node/src/minion_pages.ts) and four guesses were wrong. Facts: pre-Finish forward is on /mission/static/operate.html (minion: /mission/operate.html too); the setup record is <aux-state>/welcome.json on both roles, not a *setup* name; minion welcome save needs name+provider+model (else 400); after Welcome (and a mission) the overlord step is 'team' until Finish, not operate (setup_complete drives operate), so walkToOperate must press Finish from the team step; minion step after Welcome is 'join' until Finish, and Finish is 200 when already joined. Reset keeps the team and missions, so U6 cannot reach the empty-team 409 after Reset; it logs NOT checked (finishBlocker unit test covers it) rather than passing silently. Watch out: this worktree's aux was behind main; read main (git show main:...) for T216 code. Vet needs tags e2e,privileged to compile these files.
