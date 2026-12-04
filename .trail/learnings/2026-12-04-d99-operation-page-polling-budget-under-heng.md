---
title: "D99: Operation page polling budget under 2.5 req/s"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_5e20a90e
id: l-79cda199
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/context-meter.mjs
  - aux/packages/mission/static/operate-poll.test.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/terminal.mjs
---

Decided: throttle assist-panel.mjs loadAgents() (which calls /assist/talk and /chat/agents) to 15s when opts.feed is present while keeping /assist and /chat at 1500ms active so approvals and chat stay fast; slow context-meter.mjs to 15s and terminal.mjs loadCalls() to 15s and pause both on document.visibilityState === 'hidden' via visibilitychange; slow operate.mjs canvasPollMs (8s), statePollMs (8s), and minionListMs (12s). Ruled out: slowing shotViews (1500ms) or assist active pollMs (1500ms) since existing tests assert 1500ms and approvals/chat must stay responsive; throttling loadAgents globally without checking opts.feed broke R57/R62 offline banner tests in assist-panel.test.mjs. Watch out: pickTalk() in assist-panel.mjs must reset lastAgentsAt = -Infinity so user-initiated machine selection checks online status immediately.
