---
title: "Watch me learns skills by tapping the canvas input, not by editing the pane"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_9722bcc0
cost: { minutes: 30, tokens: 397804 }
id: l-417992ed
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/skills.ts
  - aux/packages/pane/src/live/input.ts
  - aux/packages/canvas/static/app.mjs
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/mode.mjs
  - aux/packages/aux-node/src/wire_services.ts
---

Decided: R72 records the owner's clicks at the canvas page. canvas/static/app.mjs sendInputBatch awaits learnTap.tap (lib/learn-tap.mjs) before POSTing /input, only while the Operation page has postMessaged a trellis-learn session id into the iframe. The server (mission/src/learn Recorder) matches each click to the smallest element box in a fresh pane driver snapshot (role, name, box), so the element is read before the click lands. Skills are plain app-driver skills (app_origins, learned: true, JSON block of steps) created through SkillStore in aux-node/src/wire_learn.ts, so driversForApp and skill_view see them; rename is store.patch on four exact strings (renamePatches) because the store cannot rename; delete is archive. Replay re-finds targets role+name, then name, then text, then viewport-scaled coordinates (replay.ts findTarget). Owner replay is CDP input at the found element (the owner's own hand, not held back by Apprentice mode); agent replay goes through PaneActor.act so trust mode, approvals and the ledger apply. Secrets: password/OTP/key fields (snapshot sensitive flag or secret word in the name) and credential-looking text (redact.ts) keep only chars:N, and a replay stops at them (needs_input). R73 leftover: assist/approvals.ts keeps timeout/expired requests open as pending+late with Approve/Deny (onLate hook, cancel/cancelAll, POST decision cancel); the 120 s wait itself still lives in pane/src/controller/act.ts APPROVAL_WAIT_MS (not owned). Ruled out: editing pane/ or tools/ for a run_skill kind in pane_act (not owned; agents use skill_view + steps or POST /mission/api/learn/run); hooking InputForwarder (pane/src/live/input.ts) to record, because it only logs click labels and never the typed text. Watch out: node strip-only TypeScript rejects constructor parameter properties; mission static tests only run through a src/**/*.static.test.ts entry (src/learn/learn.static.test.ts); the control must re-render its list after busy clears (found in the real browser: Replay stayed disabled after Stop and save); the canvas card clips overflow so the panel caps at 232 px and scrolls; Chrome check script lives outside the repo, results in docs/ux/v0115/build/r72-check-results.json. Not done: wiring onLate and cancelAll to the owner's Stop (agent_control.ts and stop.mjs are not owned), minion page Watch me (minion_pages.ts not owned).
