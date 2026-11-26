---
title: "Operation menu, reset dialog, and settings/new-mission modes"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_4679590a
id: l-bdcdac0f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/mission-setup.css
  - aux/packages/mission/static/mission-setup.html
  - aux/packages/mission/static/mission-setup.mjs
  - aux/packages/mission/static/mission-setup.test.mjs
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/welcome.test.mjs
---

Decided: operate.html adds #menu-wrap beside #owner-login with dropdown items (New mission -> mission-setup.html?new=1, Settings: Owner and AI/Missions/Team, Reset setup...) and #reset-dialog-backdrop; mountOperate walks parentNode in isInside() instead of .contains() so FakeElement tests work without DOM polyfills. In mission-setup.mjs, ?new=1 skips prefill and sample fallback, labels #btn-next 'Create mission', and navigates to ./operate.html?mission=<id>; when flow.setup_complete is true without ?new=1, #btn-back-operate ('Back to Operation') replaces #btn-next. In welcome.mjs (without editing welcome.html), setup_complete switches #continue-btn to 'Save', injects #back-to-operate-btn, and stays on page with 'Saved.' feedback instead of navigating through the flow. Watch out: FakeElement lacks insertBefore and contains, so guard insertBefore and use parentNode walk.
