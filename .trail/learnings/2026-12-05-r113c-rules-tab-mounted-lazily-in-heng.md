---
title: "R113c: Rules tab mounted lazily in Operation drawer"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_7c0cf219
id: l-700463ba
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/rules-tab.mjs
---

Decided to register renderRules (aux/packages/mission/static/rules-tab.mjs) directly in mountDrawerTabs() inside aux/packages/mission/static/operate.mjs with order 50, right after Alerts (20), Audit (30), and Findings (40). Ruled out eager preloading or separate drawer fetch logic because createTabRegistry().mountTabs (tabs.mjs) only invokes renderOnce(id) when show(id) is called, so renderRules neither fetches /mission/api/rules nor opens an EventSource to /stream until the user opens the Rules tab. Watch out: existing operate.test.mjs assertions on op.drawerTabs().ids had to be updated to include 'rules', and FakeDocument.querySelector does not match [data-tab='rules'] when tabs.mjs sets element.dataset.tab rather than setAttribute.
