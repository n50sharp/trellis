---
title: "The allowed-apps list has no meaning since desktop acts ask nobody, so the node does not offer it"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-723162f2
scope: repo
status: active
replaces: l-2eb4b00e
src: agent
touches:
  - aux/packages/aux-node/src/desktop_apps_http.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/mission/static/welcome.mjs
---

## Decided
panes.ts no longer calls setNodeDesktopApps (cu40), because nothing asks per app and the page's words ("Kheira asks in the mission chat the first time it uses an app") would be false. GET /mission/api/desktop/apps then answers 404 and the Owner and AI page hides the section (welcome.mjs, the path cu8e made for a node with no desktop).
The files stay as they are: they were outside cu40's list.
## Tried and ruled out
Keeping the store registered: the page would show a list that decides nothing.
## Watch out
Left as dead code for a follow-up card: aux-node/src/desktop_apps_http.ts and its test, its mounts in missions.ts and minion_pages.ts, the section in welcome.html/.mjs, and fileConsentStore in pane/src/desktop/consent.ts. An existing desktop-apps.json stays on disk and is not read.
