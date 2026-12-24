---
title: Device codes, the device list and /ca.crt in a local group, what ax27 to ax29 get from the core
author: Heng
date: 2026-12-25
branch: sf/trellis-harness/t_257af903
id: l-257af903
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/owner_devices.go
  - core/internal/fleetd/owner_local.go
  - core/internal/fleetd/frontdoor_setup.go
---

Decided (v1.5.0 ax26, docs/v1.5.0/ax20-tailscale-optional.md D4): the routes are in core/internal/fleetd/owner_devices.go:43, added by localRoutes only, so a Tailscale group answers 404. The one live code is in memory in ownerDevices (canvasState.owners), as a hash. A restart of the core ends it.

What the pages get (ax28, ax29):
- POST /ops/owner/devices/code answers {code, expires_at}. The code is 8 signs with no hyphen; the page puts the hyphen in.
- POST /ops/owner/signin {code} answers 200 {ok}, 403 {error, tries_left} with tries_left 4 to 1, 410 for a code that is dead, old, used or never made, and 429. The fifth wrong try itself answers 410, not 403 with 0 tries left, so the page shows screen 7d at once. 429 has no Retry-After: count down 60 seconds, a refused try is not counted.
- GET /ops/owner/devices answers {devices:[{id,name,added,last_used,last_addr,this_browser}]}.
- GET /ops/setup of a local group has the extra fields of localSetupStatus (frontdoor_setup.go:42). local_name, addr_changed_from and addr_changed_at are left out when empty. subnets is read from core.toml at each call (frontdoor_setup.go:167), not from the running node.

Decided, beyond the card: a code ends with the device that made it (owner_devices.go:119, the closed channel of the device). Without that, a code made on a lost device would still let somebody in for 10 minutes after "Remove" or after trellisd setup --sign-out-all. codeSignIn calls sweep first, so the sign-out-all file counts even when no other request came in.

Ruled out: subnets from the name limits of the authority certificate. It keeps the ranges of the day it was made (lannet/cert.go createCA), while core.toml is what the core listens by after a restart.

Watch out:
- A change of local_subnets without a restart shows in subnets before it counts.
- caRoutes (owner_devices.go:194) reads the authority once, when the front door is built. A new authority needs a restart.
- The 60 tries a minute are shared: somebody on the network with six addresses can keep the owner from signing a device in. The design takes that (a nuisance, not a way in).
- add (owner_local.go:252) is signIn with the lock held; the code is used up only after the device is saved.
- ownerDevices.ahead exists for the tests only.

Not covered: every test runs on 127.0.0.x in one process. No real browser or iPhone has downloaded /ca.crt, and the pages (ax28, ax29) do not exist yet.
