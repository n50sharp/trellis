---
title: Owner and AI page shows no desktop allowed-apps list any more; remove its code in one card
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-5b84127d
scope: repo
status: active
replaces: l-62f6d9a2
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/static/welcome.mjs
---

## Decided
cu8d placed the allowed-apps list on each machine's Owner and AI page. Since cu40 (owner, 22 Dec 2026) no desktop app needs a yes, so the node registers no list and the page hides the section.
Still true for other per-machine lists: one node-local module mounted in both aux-node/src/missions.ts and minion_pages.ts, because the overlord has no path to a minion's file.
## Tried and ruled out
Turning it into a list of blocked apps: the owner's decision asks for no setting and no list, and the fixed refusals in pane/src/desktop/consent.ts need none.
## Watch out
Removal must take the route, both mounts and the page section together, else the page asks for a route that is not there (harmless, it hides on 404).
