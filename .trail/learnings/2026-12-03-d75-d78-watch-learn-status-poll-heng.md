---
title: "D75 D78: Watch/Learn status poll and agent-opened panes on canvas"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_cc92a603
id: l-2743b8d6
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/operate.mjs
---

Decided: (1) In aux/packages/mission/static/learn.mjs, refreshApiStatus() now starts apiTimer via ensureApiTimer() whenever st.apiRec is running (including sessions started by Kheira/explore, not just UI start()), calls refreshSkills() when st.apiRec transitions from running to ended (and endStepRec() calls refreshSkills() when st.rec ends), and refreshMode() falls back to refreshSkills()+refreshApiStatus() when alwaysShow is true and MODE_URL fails or missionId is empty (minion-operate.mjs). (2) In aux/packages/mission/static/canvas-slots.mjs (and inline in minion-operate.mjs), isAgentOpenedPane/sameAppPane identify newly opened agent panes (source mission_task or agent) and place them on an empty canvas or a canvas showing the same app across operate.mjs (renderPanePickers, autoAgentKey) and minion-operate.mjs (applyPanesData). Ruled out: importing canvas-slots.mjs from minion-operate.mjs because aux-node/src/minion_pages.ts serves a strict module whitelist (tested by minion-operate.test.mjs). Watch out: in operate.mjs, autoAgentKey is cleared if serverSlots changes from outside or when the user picks a pane, and existing panes on initial load are seeded so R51/D34 explicit-empty tests keep their behaviour.
