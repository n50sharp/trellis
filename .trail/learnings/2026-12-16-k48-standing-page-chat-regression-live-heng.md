---
title: K48 standing page-chat regression (live list + offline replay)
author: Heng
date: 2026-12-16
branch: k48/regress-page-chat
id: l-8d95edda
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call_replay.test.ts
  - "aux/packages/agent-runtime/src/model_call.ts#modelStream"
---

Before you call a Kheira upgrade good, run scripts/regress-page-chat/run.sh after release-deploy (owner re-attaches the OSIRIS tab and Reloads the add-on first). It sends the K43/K47 12-request list in the page chat as shown and judges it against fixed numbers in its README (12/12 turns, 8/8 routes, 4/4 searches, 0 closing lines, 0 lost or 120 s-cut model requests, 0 junk or text-after-call stored replies, every guard cut kept and continued, at most 3 failed page steps per turn, longest turn under 180 s). Why: model-side regressions (deepseek runaways, guard cuts, stalls) do not show in unit tests and K33-K47 each needed a hand-built driver to find them. model_call_replay.test.ts is the offline half: the four real K36 cut shapes x 50 chunk splits through a whole AgentRuntime turn; if a live FAIL shows a new junk shape, add it to that test's FIXTURES so the guard (modelStream extra-text cut, K44) is held offline. K46 Enter-before-list-click is a WARN, not a FAIL, until the model follows it (K47: 0 of 8 route turns).
