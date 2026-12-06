---
title: "A command answer's own view link is opened in the owner's attached tab"
author: Heng
date: 2026-12-06
branch: v1011-changi
id: l-d1318717
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/plan/command_step.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps.ts
---

Decided: plan/command_step.ts createCommandWay.direct takes show (runner/run.ts passes it only when run.attached) and opens viewAddress(answer) in the pane through the new CommandPorts.show; a step whose words are about showing (SHOW_STEP: in view, show, fly to, zoom, on the map...) opens it even when not attached. viewAddress takes ONLY the app's own origin and an address with a #fragment or ?query (a view state): a url/link/href field under a view record first, then any such field outside record lists, then an address in the answer's words. aux-node wire_learn.ts LearnWiring.showAddress navigates the pane (panes.exec kind navigate, as the agent) after an origin check; nodeStepPort wires it. Found in the God's Eye View source (read-only): aircraft_in_area/get_aircraft_track read /api/flights through a standalone source (src/tools/services.js createFlightSource), NOT the Live Flights layer, so the layer being OFF did not cause the v1.0.10 hang; but their answers carry data.view.url (suggestView: area framed, flights layer on), so opening it is what turns the layer on and puts the place in view for the watching owner. Also: direct's line now adds '(1 of N; source X, at hh:mm:ssZ)' from the answer's own source/observed_at fields. Ruled out: navigating on every watch check (it would yank the owner's camera every 30 s). Reuse: none in Hermes Agent or pi (no app-view links); reused Kheira's own panes.exec navigate. Watch out: aux-node imports @trellis/mission from the main checkout here, so the show port is only exercised end to end after merge.
