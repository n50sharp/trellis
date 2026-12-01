---
title: R99b Open in my real browser UI and routing
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_d02a5d14
id: l-6f5d7763
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/open-app.mjs
---

Decided: mountOpenApp (aux/packages/mission/static/open-app.mjs) adds an 'Open in my real browser' checkbox (.open-app-real / .open-app-real-box, reusing .open-app-allow styling) visible only for http(s) addresses, off by default, posting real_browser: true and showing 'Opening in your browser...' while waiting; localOpenAppFetch (minion-operate.mjs) forwards real_browser: true to /mission/api/minion/open-app. Overlord createOpenApp (mission/src/openapp/service.ts) skips the [pane] askLocal check when real_browser is true, calling openLocalTab or lazy-importing nodeBrowserExt().openTab(url) on the overlord and forwarding real_browser: true over fleet for minions; createOpenAppMinion (minion.ts) and minion_pages.ts handle real_browser: true via openTab before checking CDP panesHost so nodes without [pane] still work. Ruled out: editing wire_ui_overlord.ts or wire_ui_minion.ts (outside card owns:), using lazy nodeBrowserExt() fallback instead. Watch out: wire_ui_overlord.ts openAppTimeoutMs defaults to 30 s while BrowserExtService.openTab waits up to 45 s for a cold-started browser, so fleet-forwarded real_browser opens on a cold minion could hit the 30 s overlord timeout if the browser takes >30 s to connect.
