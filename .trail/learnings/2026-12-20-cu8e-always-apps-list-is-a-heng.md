---
title: "cu8e: Always apps list is a node-local read/forget route, no add route"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_2bc3aa3b
cost: { minutes: 1, tokens: 2184 }
id: l-2eb4b00e
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/mission.go
---

Decided: the Owner and AI page (welcome.html/.mjs) lists this machine's Always apps via GET /mission/api/desktop/apps and forgets one via POST /mission/api/desktop/apps/forget, served by aux-node/src/desktop_apps_http.ts (setNodeDesktopApps/nodeDesktopAppsHttp, same pattern as memory_http.ts), mounted in missions.ts http() and minion_pages.ts after the Host/Origin checks. There is deliberately NO add route: Always is only given in the mission chat ask (consent.ts, cu8); an agent or a page able to allow apps by words is the wrong direction. Rows sent to the page are {app_id,name,kind,since} only; 'by' (mission/agent id) is not sent. Ask again is one press, no confirm; no chat word to forget (owner decisions 20 Dec 2026). The section is hidden during first setup (the list is not even requested) and on a 404 (node with no desktop). Ruled out: a team-page card (the overlord has no path to a minion's file) and a second route copy like isolation's (welcome/api.ts + minionui/ui.ts). panes.ts builds the store once (appsStore) and passes it to desktopConsent through its optional store option, so the page and the consent check share one store; setNodeDesktopApps(null) on close. A node started with an injected ctx.desktop registers no store, so its route answers 404. Watch out: (1) consent.ts is cu8's file; this card only calls list()/forget(). fileConsentStore re-reads its file on every call, so a yes given in chat shows on the page without a restart. (2) The overlord POST guard is in Go, not in aux: core/internal/fleetd/mission.go missionOwner (owner login, untagged tailnet device) then canvas.go canvasSameOrigin (Host, JSON content-type, Sec-Fetch-Site, Origin). On a minion the guard is minion_pages.ts hostOk/originOk, tested in minion_pages.test.ts. (3) The page never writes an Always row; the list shows only what store.allow() wrote elsewhere.
