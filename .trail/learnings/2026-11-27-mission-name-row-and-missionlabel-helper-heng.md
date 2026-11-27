---
title: Mission name row and missionLabel helper
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_1b49997c
id: l-a06339f5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/mission-setup.html
  - aux/packages/mission/static/mission-setup.mjs
  - aux/packages/mission/static/mission-setup.test.mjs
  - aux/packages/mission/static/mission.mjs
  - aux/packages/mission/static/operate.mjs
---

Decided: missionLabel() in aux/packages/mission/static/mission-label.mjs returns trimmed m.name, else <=40-char objective/text with ellipsis, else 'Mission ' + last 6 chars of mission_id. Ruled out: putting name in getForm() when empty because existing deepEqual tests in mission-setup.test.mjs expect no empty name key. Watch out: FakeElement in fakedom.ts implements set title() without a getter, so tests must check getAttribute('title') rather than .title.
