---
title: T211 ui wiring needs one missions.ts line
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_f8243684
cost: { minutes: 6, tokens: 101510 }
id: l-f5b62ef4
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/wire_tail_overlord.ts
  - aux/packages/aux-node/src/missions.ts
---

decided: wireUiOverlord returns a Disposer with http(); missions.ts http() chains unwireUi.http after unwireTail and passes configDir/stateDir (one-line edit outside owns, unavoidable: the card says chain into http()). Assistant profile overlord-assist.toml is created on first start copying overlord.toml's model; welcome agents=[overlord, overlord-assist]. Terminal: sendRun=fleet.send kind terminal.run; localRun=core term.run whose result is also fed to onOut; terminal.out subscribed on the port. watch out: no SSE publisher exists for the terminal event (kanban owns its own streams), so deps.publish is optional and not yet supplied by missions.ts; planner agent name assumed 'overlord'.
