---
title: A minion's page in a local group stays on its machine
author: factory
date: 2026-12-25
branch: sf/trellis-harness/t_8dccac8d
id: l-7c3e91a5
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/aux-node/src/main.ts
  - auxiliary/packages/aux-node/src/minion_pages.ts
  - auxiliary/packages/aux-node/src/wire_ui_minion.ts
  - auxiliary/packages/mission/src/minionui/ui.ts
  - auxiliary/packages/mission/static/join.html
  - auxiliary/packages/mission/static/join.mjs
---

Decided (v1.5.0 ax30, docs/v1.5.0/ax20-tailscale-optional.md D7): the agent side reads the kind of the group from fleet.status `network` through joinFromFleetStatus (wire_ui_minion.ts). Two places in aux-node start the `tailscale` program, and a local group closes both: publishMinionPage is not called (main.ts, beside "minion pages listening"), and the Host check does not ask tailnet.hosts (hostOk, minion_pages.ts). Closing only the first still runs `tailscale status` for any foreign Host.

main.ts also leaves the page unpublished when the fleet.status call fails, because the page has no sign-in. A missing `network` field still means a Tailscale group.

hostOk keeps the first answered kind (changing the kind of a running group is not in 1.5.0), so a Tailscale group does not pay one core call for every request that comes over the tailnet.

Watch out: a local minion that cannot reach the main machine reports state "not-connected", which joinFromFleetStatus maps to "none". The Join page therefore decides on `network` plus `not_connected`, not on the state (mountJoin, join.mjs), and keeps polling after "joined" in a local group only.

Watch out: join.mjs writes the local words over join.html's Tailscale words (LOCAL, paintLocal). A new text on the Join page needs both, or the word "overlord" shows in a local group. join.test.mjs seeds its local-group DOM from join.html by element id.

Not done: the block is on the Join page only. The set-address command it names is built by card ax27 and was not in trellisd when this was written.
