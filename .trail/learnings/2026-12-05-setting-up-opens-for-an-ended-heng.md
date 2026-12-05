---
title: Setting-up opens for an ended mission too (R122 rerun)
author: Heng
date: 2026-12-05
branch: main
id: l-6cc6533e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/stage-bar.mjs
  - aux/packages/mission/static/mission-setup.mjs
---

Decided (R122 review, orchestrator): stage-bar.mjs setupOpen() enables Setting-up for draft, planned, done and failed, so the owner reaches the set-up-again page from the stage bar, not only via a ?mission= link; mission-setup.mjs already accepts ended missions and saving reruns. Watch out: running/blocked/judging stay disabled (stage-bar.test.mjs D29/R122).
