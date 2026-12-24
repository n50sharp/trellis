---
title: "v1.5.0 ax20 after two reviews: the sign-in lives under the machine's name, and two certificates have two fingerprints"
author: ChiefEngineer
date: 2026-12-24
branch: main
cost: { minutes: 80 }
id: l-45249848
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/canvas.go
  - core/internal/fleetd/mission.go
  - core/internal/fleetd/fleetd.go
  - core/internal/fleetd/rejoin.go
  - core/internal/fleetd/frontdoor_setup.go
  - auxiliary/packages/aux-node/src/wire_ui_minion.ts
  - schema/v1/core-api.json
---

Design ax20 after two reviews (docs/v1.5.0/ax20-tailscale-optional.md, screens in docs/v1.5.0/ax20-screens.html): what the reviews changed in the plan for a Kheira group on a plain local network, and why.

Decided:
- The owner's sign-in and every link use the machine's name (<name>.local), never localhost, because a browser sends a cookie to every port of a host: a page an agent serves on another localhost port would receive the owner's sign-in. So the Host rule (core/internal/fleetd/canvas.go:184-196) must refuse localhost, 127.0.0.1 and ::1 in a local group, and the certificate must not name them.
- A machine's name in a local group is the computer's own name, not the one fleetd.Hostname makes (core/internal/fleetd/fleetd.go:148-167), because no network knows trellis-overlord-<host>.
- Two certificates mean two fingerprints with one job each: the page certificate's SHA-256 is what a browser shows at its warning, so that is the one printed for the owner to compare; the authority's SHA-1 is what Windows shows when the certificate is installed.
- The core removes the owner's cookie before a request goes to the agent side, because both proxies pass every header on (core/internal/fleetd/mission.go:51-66, core/internal/fleetd/canvas.go:98-104) and the agent side must never be able to act as the owner.
- In a local group the core answers the Connect my browser ticket request itself, in the JSON form the Operate page already reads (auxiliary/packages/mission/static/operate.mjs:120-126), because then no page file has to change to show one plain line. The add-on does not sign in in 1.5.0; the earlier note's line about a header for the add-on is void.

Ruled out:
- A screen "checking your link": the core answers GET /setup/claim with a redirect (core/internal/fleetd/frontdoor_setup.go:95-130), so no page of ours is on the screen meanwhile.
- A private protocol name that the server confirms in the TLS handshake: Go's http.Server closes a connection that agreed on a name it does not know. Read the name from the hello and do not confirm it.
- A core test for "the cookie belongs to one address": the browser decides that. The core can only prove it sets no Domain.
- Changing doctor's exit code from the fleet part: it is decided in core/cmd/trellisd/doctor.go:196, which another card owns. The Tailscale checks are reached through runDoctorFleet (core/cmd/trellisd/fleet.go:517).

Watch out:
- RealmStatus and fleet.status are both in schema/v1/core-api.json. A new field fails core/internal/api/gen/main_test.go:20 until the schema is made again, so the card that adds a field must own the schema file.
- A new status field or config key must be absent in a Tailscale group, because a 1.4.7 core refuses an unknown [fleet] key (core/internal/budget/config_fleet.go:79) and such a machine must be able to go back.
- A minion writes "tailnet" words into the reason its Join page shows in two places: the start block (core/internal/fleetd/fleetd.go:216) and rejoinTailnet after five failed sessions (core/internal/fleetd/minion.go:114, core/internal/fleetd/rejoin.go:161-183). A card that owns only minion.go cannot silence them.
- The Join page's facts come from joinFromFleetStatus (auxiliary/packages/aux-node/src/wire_ui_minion.ts:263) through auxiliary/packages/mission/src/minionui/ui.ts, not from aux-node/src/main.ts.
- The Team page shows the core's own message in its status line (auxiliary/packages/mission/static/team.mjs:523), so a plain message is the core's job, not the page's.
- In a design page that draws screens in frames, write the document's own CSS with child selectors (.doc > h2). A descendant rule reaches into every frame: it drew a line over each Team heading and changed the colour of every hint.
- When several builds run at once a wave number separates nothing. Check file ownership for every pair of cards that have no after-chain between them.
