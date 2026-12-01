---
title: "Page files: one sender with ETag, 304 and gzip"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7d0468fa
cost: { minutes: 5, tokens: 84561 }
id: l-56deb2fd
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/web/static_send.test.ts
  - aux/packages/mission/src/web/static_send.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/canvas/src/server/index.ts
---

Decided: mission/src/web/static_send.ts sendStaticFile(req,res,file,contentType) is the single sender for mission routes.ts serveStaticFile, aux-node minion_pages.ts sendFile/sendUnder and canvas server serveStaticFile. It keeps Cache-Control: no-cache (so an upgrade shows at once) and adds ETag = size-mtime-sha1 (kept in memory per file, re-read only when size/mtime/ctime change), 304 on If-None-Match (list, W/ and * accepted), gzip for text/js/css/json/svg only when Accept-Encoding allows (cached per file version; the gzip form has its own '-gz' ETag and Vary: Accept-Encoding). It returns false for a missing file so each caller keeps its own 404 format; path checks stay in the callers. HEAD now gets the same headers as GET. Ruled out: moving the helper to a shared package (no new dependency or package.json change allowed; aux-node and canvas import it by relative path like aux-node already does for mission). Not cached in memory above 2 MB (the extension zip). Watch out: operate.html, terminal.mjs/css, minion-terminal.mjs and context-meter.mjs are served by mission/src/minionui/ui.ts with Cache-Control: no-store and no ETag, not by this helper, so they still download every load (about 38 KB gzip-less on the second minion load; first load is 249 KB gzipped vs plain). Moving them onto sendStaticFile needs a follow-up card that owns ui.ts (operate.html is built per request by minionOperateHtml, so it would need an ETag from its built bytes). A same-size edit inside one mtime tick and ctime tick would keep the old ETag.
