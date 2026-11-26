---
title: setup_complete gates the flow; operate only after Finish
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_8ad58fa5
cost: { minutes: 7, tokens: 155915 }
id: l-1334e359
scope: repo
status: active
src: agent
---

Decided: setup_complete lives in welcome.json (createWelcome.complete/reset/setupComplete), flowState() returns step operate ONLY when setup_complete is true; when every step is done but Finish is not pressed the step stays team (overlord) or join (minion), because the Finish button sits there and routes.ts forwards operate.html to the current step page (otherwise a redirect loop). finishBlocker() gives the 409 reason; team.invited (request_sent|pending|joined) lets Finish pass before anyone has joined. Reset deletes only welcome.json (models.toml, missions, team, vault untouched). Ruled out: a separate setup.json (contract says reuse welcome.json; old files read as not complete). Watch out: routes.ts reads service.welcome, which nothing set before; wireUiOverlord now assigns router.welcome, so the page gate is live in the real chain and mission_http.test.ts / ui_wiring.test.ts (not in owns) were adjusted to expect 302 before Finish. Flow deps in wire_ui_overlord swallow core errors (empty team, 0 online) so the gate never 500s.
