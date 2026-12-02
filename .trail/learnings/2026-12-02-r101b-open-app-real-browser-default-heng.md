---
title: R101b Open app real browser default and minion three-way route
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_b1a32ef4
id: l-ba937ec7
scope: repo
status: active
src: agent
---

Decided: open-app.mjs (shared by operate.mjs and minion-operate.mjs) now ticks 'Open in my real browser' by default whenever the entry is an http(s) address or a browser shortcut line (client-side browserLineUrl matching openapp/auto.ts), sends no real_browser while ticked (auto), sends real_browser: false only when unticked, keeps the form open after opening to show 'Opened in your browser' or the node's note as is in .open-app-started, and treats browserLineUrl entries as web opens so isDesktop is false and onOpened selects the pane on the canvas. operate.mjs onAppOpened preserves pane.source (e.g. browser_ext) instead of hardcoding owner_open_app. minion-operate.mjs localOpenAppFetch forwards real_browser (true or false) for both url and desktop_app; minion-operate.css adds .open-app-hint and .open-app-started. aux-node/src/minion_pages.ts handleMinionOpenApp reuses R101a helpers (browserLineUrl, browserMode, notSetUpNote, noAnswerNote, AUTO_OPEN_TAB_WAIT_MS, AUTO_OPEN_TAB_TOTAL_MS) for the same three-way choice as the node. Ruled out: importing TypeScript src/openapp/auto.ts directly into static open-app.mjs (no bundler on static/), so browserLineUrl is mirrored in open-app.mjs and tested in open-app.test.mjs. Watch out: .open-app-real shares the .open-app-allow class, so querySelector('.open-app-allow') matches realRow first (use h.state().allowVisible or .open-app-allow-box in tests).
