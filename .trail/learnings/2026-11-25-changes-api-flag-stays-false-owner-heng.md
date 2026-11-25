---
title: "changes api flag stays false, owner docs written"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_ae246bb3
cost: { minutes: 1, tokens: 1050 }
id: l-fb580fab
scope: repo
status: active
replaces: l-8fdfc7bf
src: agent
touches:
  - schema/v1/aux-api.json
  - aux/packages/mission/src/web/routes.ts
  - docs/changes.md
  - docs/setup.md
---

Decided: schema/v1/aux-api.json keeps implemented=false for GET /mission/api/changes because aux/packages/mission/src/web/routes.ts mounts no changes route and changes/index.ts still exports the T135 stub handleChanges; the real handler in changes/api.ts is unmounted. A follow-up card must mount it and then flip the flag. docs/changes.md points the owner to the Approvals tab (change card from the chat approval message), not a Changes tab. docs/setup.md names docs/windows-permanent.md as plain text (no link) until T153 lands. Supersedes the earlier learning that said the flag was flipped true.
