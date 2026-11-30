---
title: R75-9 Learn API canvas controls and review card
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_cfb7eacf
id: l-dc9dd1f2
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.css
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn.test.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/static/operate.test.mjs
---

Decided: put the Learn API toggle (.learn-api-toggle), red Learning API badge (.learn-api-badge), review card (.learn-review-card), and Learned ops list (.learn-ops-list) inside mountLearn (aux/packages/mission/static/learn.mjs and learn.css), so both overlord (operate.html/mjs) and minion (minion-operate.html/mjs) get the exact same Apprentice-only controls without duplicating logic or adding new static files to minion_pages.ts. Review card sits at the top of .learn-panel above the Watch-me form so Keep/Drop/Rename and works/failed status are immediately visible on stop, and normalizeReview handles both R75-3 candidates and R75-2 raw endpoints. Watch out: operate.mjs getPane() returns null unless /mission/api/missions/<id>/canvas-state returns a valid rev and owner_panes and /canvas/?pane=...&embed=1 returns 200.
