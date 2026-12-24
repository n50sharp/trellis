---
title: "v1.5.0 ax20: a group on a local network is a second tailnet.Node, with its own owner sign-in"
author: ChiefEngineer
date: 2026-12-24
branch: main
cost: { minutes: 150 }
id: l-2062ca2a
scope: repo
status: active
src: agent
touches:
  - core/internal/tailnet/tailnet.go
  - core/internal/fleetd/fleetd.go
  - core/internal/fleetd/mission.go
  - core/internal/fleetd/canvas.go
  - core/internal/fleetd/join_server.go
  - auxiliary/packages/aux-node/src/tailnet.ts
---

Design ax20 (docs/v1.5.0/ax20-tailscale-optional.md, screens in docs/v1.5.0/ax20-screens.html): a Kheira group on a plain local network, with Tailscale kept as the default.

Decided: a second kind of network is a second implementation of tailnet.Node (core/internal/tailnet/tailnet.go:29-37), chosen by [fleet] network in core.toml and built through Config.NewNode (core/internal/fleetd/fleetd.go:75, core/cmd/trellisd/fleet.go:72-75). The callers of WhoIs, Dial and Listen in fleetd and natsx do not change, because the new node returns an open TLS connection from Dial and answers WhoIs from the key proven in the handshake. A machine's network key is its own stable key, separate from the signing key, because the signing key rotates (core/internal/fleetd/fleetd.go:343-376) while the registry row hangs on the network key (core/internal/registry/registry.go:121).

Ruled out: reusing an "overlord CA" or "TLS on NATS" (neither exists: NATS trusts the tunnel, core/internal/natsx/server.go:7-13); a password for the owner (it works twice, a code works once); plain http (the microphone and Copy need https: auxiliary/packages/mission/static/voice.mjs:1009, auxiliary/packages/mission/static/team.mjs:93); one group with both kinds of machine and changing a group's kind (both need a main machine that speaks both networks); our own mDNS or a network scan (the pinned key already makes a typed address safe).

Watch out:
- The tag a peer carries means nothing on a local network, since anybody can connect. A join there must need a valid invite before join.Evaluate writes a row (core/internal/join/join.go:229), or anybody on the network can fill the Team page with requests.
- A request from 127.0.0.1 must get no owner right: an agent on the main machine could otherwise approve its own actions through the front door.
- Ask for a client certificate only on the link's protocol name. A browser that is asked shows a certificate chooser.
- A minion's page has no sign-in and answers as the owner to whoever reaches it (auxiliary/packages/aux-node/src/minion_pages.ts:535); it is published by the system program tailscale serve (auxiliary/packages/aux-node/src/tailnet.ts:176), not by the core. In a local group the agent side must not start that program even when it is installed.
- The add-on's calls come from the add-on's own origin and carry no cookie, so a cookie gate refuses them: the rule for them (core/internal/fleetd/canvas.go:155-163) relies on the device itself being the owner's. A local group must give the add-on its own device secret in a header.
- Browsers do not take Ed25519 certificates for pages: the page certificate is ECDSA, the link between machines can be Ed25519.
- In a card text write the full path with every line number: fleet.go, overlord.go, minion.go, main.ts and protocol.ts each name two or more files in this repo.
