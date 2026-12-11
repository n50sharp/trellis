---
title: Minion page mission picker scopes chat and canvas together
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_2bb098d1
id: l-01c741f8
scope: repo
status: active
src: agent
---

Decided: minion-operate.html/.mjs/.css add header #mission-picker + #mission-list ('This machine' first, then open missions sorted with waiting first, pills needs-you / waiting-for-<app> / running / paused / done / failed), #needs-you-chip + #needs-you-list, fixed #chat-to header + #waiting-line, #canvas-owner, and hide #assist-panel .assist-talk in CSS so chat and canvas cannot diverge. Reused c1 kheira:mission-selected / kheira:missions-waiting from talk-to.mjs and c1 mission-select CSS. Ruled out: remounting mountAssist on every target switch because DOM refs (.assist-input/.assist-log) and open listeners stay intact via assistHandle.setMission(missionId), while an assistFetch wrapper drops stale GET/POST responses if pickedId changed mid-flight (so late m1 replies never leak into m2). Watch out: (1) minion-operate.test.mjs requires #mode-chip in .stepsbar in exact order, #estop inside #minion-stop-slot, and no hex colors or url() in minion-operate.css; (2) when /mission/api/minion/missions returns waiting:false for a mission, prune waitingFromChat from talk-to.mjs so #mission-picker-dot (.pdot) does not stay stuck visible.
