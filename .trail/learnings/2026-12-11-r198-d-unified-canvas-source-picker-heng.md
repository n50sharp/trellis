---
title: R198-D unified canvas source picker and now feed
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_535d8b87
id: l-715b95fb
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/canvas-slots.mjs
  - aux/packages/aux-node/src/minion_pages.ts
---

Decided: Keep <select id="pane-picker-main"> and <select id="pane-picker"> synced & hidden behind a machine-grouped #canvas-source-btn / #canvas-source-list listbox using buildCanvasSourceGroups & formatCanvasNowLine in aux/packages/mission/static/canvas-slots.mjs, instead of replacing <select> directly. Ruled out: removing <select> or switching it to <optgroup> unconditionally breaks legacy FakeDocument tests (r180-owner-pick, v104-pageui, operate-no-mission, operate.test.mjs desktop exclusion); keeping the legacy pane-only <select> path when #canvas-source-list is absent preserves 100% compatibility while live HTML renders every pane, tab, native app, Terminal, Assigned tasks, and Plan. Moved #terminal-slot inside #canvas-view-main on operate.html and added #canvas-tasks / #canvas-terminal (never #terminal-slot or #terminal-panel, which minion_pages.test.ts and wire_ui_minion.test.ts forbid) on minion-operate.html, whitelisting terminal.css in aux/packages/aux-node/src/minion_pages.ts and adding setNode(nodeId) on mountTerminal in terminal.mjs. Deleted card-size.mjs and card-size.test.mjs. Watch out for: (1) applyCanvasChoice/loadSharedCanvas must keep src:tasks, src:plan, and src:terminal:* valid across polls and sync pendingTerminalNode into mountTerminal once mounted; (2) minion-operate.css must keep .minimized-strip/.all-minimized and avoid #hex colors or url() rules tested by minion-operate.test.mjs.
