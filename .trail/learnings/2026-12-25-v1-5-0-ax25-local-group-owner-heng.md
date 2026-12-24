---
title: In a local group a signed-in browser is the owner, how the gate works and what ax26 to ax29 build on
author: Heng
date: 2026-12-25
branch: sf/trellis-harness/t_c743861a
id: l-c743861a
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/owner_local.go
  - core/internal/fleetd/mission.go
  - core/internal/fleetd/canvas.go
  - core/internal/fleetd/frontdoor_setup.go
---

Decided (v1.5.0 ax25, docs/v1.5.0/ax20-tailscale-optional.md D4 and D8): missionOwner (core/internal/fleetd/mission.go:44) is the one gate of every owner route. The /canvas/ route calls it too; its own copy of the check is gone. With Config.Local it asks ownerDevices.signedIn (core/internal/fleetd/owner_local.go:182), otherwise it runs the WhoIs lines as before. A new owner route needs only missionOwner.

How it holds together:
- The list lives in canvasState.owners, so SetCanvas must carry it over (canvas.go:97), as it does the counts. The running core is the only writer of owner-devices.json. It reads the file once and then trusts its memory, so an edit by hand is seen only after a restart.
- sweep runs at every request: it applies owner-signout-all and the 90 days. ax26 should call it before it reads the list, and use drop, save and record for a removal: drop closes the device's channel, which ends its open streams.
- hold replaces the context of the request in place (`*q = *q.WithContext`), because missionOwner gives its callers only a login. One goroutine per open request also looks at owner-signout-all each second, so a stream closes within about a second of the command, when no other request comes in.
- SignOutAllOwners writes the file; ax27 should call it. A time in whole seconds would let a device added earlier in that same second stay signed in.
- The time of last use goes to the file at most once an hour. The list in memory is exact.
- The ledger event is config_change with file owner-devices.json. Signing all out is one event with the count in it, not one per device.

Ruled out: checking the Origin only on a POST in a local group. SameSite=Strict still sends the cookie from another https port of the same machine, so a WebSocket (a GET) from there would come in as the owner. A Tailscale group keeps its rule for GET.

Watch out:
- An open file (openFiles) goes to the agent side with no header but If-None-Match, and with no query. A sign-in page that needs a query or a sixth file does not work.
- POST /ops/owner/signout needs Content-Type application/json, like every POST behind the gate.
- An owner link opened in a browser that is signed in already adds a second device; the first stays in the list until it is removed or 90 days old.

Not covered: every test runs on 127.0.0.1 in one process. No real browser has been tried with the cookie, and the pages (ax28, ax29) do not exist yet, so the redirect to signin.html ends in a 404 from the agent side until ax28.
