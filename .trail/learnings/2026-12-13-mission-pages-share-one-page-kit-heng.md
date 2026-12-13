---
title: Mission pages share one page kit
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_78a7408f
cost: { minutes: 12, tokens: 133602 }
id: l-e0af5e98
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/audit-tab.mjs
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/static/chat.mjs
  - aux/packages/mission/static/floating.mjs
  - aux/packages/mission/static/join.mjs
  - aux/packages/mission/static/kanban.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/loading.mjs
---

## Decided
DOM builder, stylesheet link and navigate live only in mission/static/page-kit.mjs (node, ensureCss, navigate). A file a minion page imports must also be in PAGES in aux-node/src/minion_pages.ts or it is a 404 there. ensureCss(doc, file, attr): attr is how a link already made is found; without attr it matches by file name, which startup.mjs needs because the page HTML already links startup.css.
## Tried and ruled out
No page_kit.static.test.ts bridge: mission's test script already globs static/**/*.test.mjs, a bridge would run it twice. apiJson/readJsonSafe were not merged: their error shapes differ and the pages show them (v1.3).
## Watch out
Under node the page modules are file: URLs, so no stylesheet is linked; static/page-kit.test.mjs loads them under an http: URL with node:module registerHooks to check the links. operate.mjs (navigate, svg maker) and goal-check.mjs (el) still build inside their own closures. The stage bar also links mode.css and, through the page loader, loading.css.
