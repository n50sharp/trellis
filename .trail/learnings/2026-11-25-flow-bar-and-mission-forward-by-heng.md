---
title: flow bar and /mission forward by step
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_915fb4ff
cost: { minutes: 4, tokens: 68005 }
id: l-f1aa7a57
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/mission/src/welcome/flow.ts
  - aux/packages/mission/static/welcome.mjs
---

Decided: routes.ts takes an optional welcome (WelcomeApiDeps) option; with it GET /mission/ forwards to the flow step page unless step is operate (then old index.html is served), and /mission/api/flow|welcome are routed via handleWelcome. Without it nothing changes. flow-nav.mjs injects its own css link (html pages not owned) and is mounted by dynamic import in welcome/mission-setup/team .mjs; operate.mjs already loaded it optionally. Watch out: startMissions (aux-node/src/missions.ts) must pass welcome: {welcome, flow, owner} or the redirect and flow API stay inert (not owned by T213).
