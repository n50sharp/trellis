---
title: Minion page files go through the cached sender
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7b914617
cost: { minutes: 3, tokens: 66544 }
id: l-e07d2736
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/minionui/d52d.test.ts
  - aux/packages/mission/src/web/static_send.ts
  - aux/packages/mission/src/minionui/ui.ts
---

Decided: the five minion page files (operate.html, terminal.mjs/css, minion-terminal.mjs, context-meter.mjs) are served in minionui/ui.ts handle() by web/static_send.ts, so they get ETag + 304 + gzip + Cache-Control: no-cache instead of no-store. Two of them are not files on disk: operate.html is minion-operate.html run through minionOperateHtml, and minion-terminal.mjs is the MINION_TERMINAL_SHIM string. So sendStaticFile got an opts.transform (+variant name) that caches the built page on the file's cache entry (dropped when the file changes), and a new sendStaticText(name, text) for the shim. Ruled out: reading the file and hashing per request in ui.ts (that is what C4 removed). Watch out: the shim is ~225 bytes, below the 256-byte gzip floor, so it passes minGzipBytes:0 to still answer gzip; the shared floor is unchanged for every other caller. MinionUiDeps.staticDir (default STATIC_DIR) exists only so d52d.test.ts can change a file and see a new ETag. The 404 path still answers JSON E_NOT_FOUND when sendStaticFile returns false. Run pnpm install --frozen-lockfile in a fresh worktree before running tests (no node_modules).
