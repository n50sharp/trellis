---
title: A group on a plain local network, what fleetd does and what it leaves
author: Heng
date: 2026-12-25
branch: sf/trellis-harness/t_5890cac9
id: l-19548153
scope: repo
status: active
src: agent
touches:
  - core/internal/budget/config_fleet.go
  - core/internal/fleetd/fleetd.go
  - core/internal/fleetd/overlord.go
  - core/internal/fleetd/join_server.go
  - core/internal/fleetd/minion.go
  - core/internal/fleetd/frontdoor_tls.go
  - core/internal/registry/registry.go
  - core/cmd/trellisd/fleet.go
---

Decided (v1.5.0 ax24, docs/v1.5.0/ax20-tailscale-optional.md D1 and D3): `[fleet] network = "local"` with `local_subnets` makes serveFleet (localGroup, core/cmd/trellisd/fleet.go:112) build the lannet node in place of the tailnet one. Everything new hangs on fleetd.Config.Local, and a Tailscale group keeps its status JSON key for key (TestTailscaleStatusHasNoNewKey).

A valid caller on a local network proves only that it has some key, and anybody can make one. So three things differ from a tailnet:
- a key with no row must bring a valid invite, or the join is refused with `invite_required` before join.Evaluate and nothing is written (needsInvite, join_server.go:129). joinMu lets one join run at a time, or two keys could both find the same invite valid. registry.InviteState (registry.go:402) reads and never uses up;
- callers without a key, and callers whose key no machine has, are counted and give at most one ledger event a minute for all of them (reportRefused, overlord.go:204). A peer_rejected event is held to one a minute as well;
- GET /v1/realm answers link callers only.

FleetConfig must stay comparable: coreconfig_test.go compares it with `!=`. LocalSubnets is therefore a [4]netip.Prefix array, not a slice; a slice breaks go vet in a file you may not own.

Do not call lannet Ensure while the node has no address inside its networks: it would make a certificate for nothing. refreshLocal (frontdoor_tls.go:124) waits for the next tick instead, so a fresh main machine that starts without its network has no page certificate until then.

Not covered: every test uses free ports of 127.0.0.1 in one process. Two real machines, the real ports 4443 and 4222 on a main machine, and name lookup on a real network were not tried. The certificate authority's limits are fixed when it is made (lannet/cert.go), so a later change of local_subnets or of the computer's name does not reach it. The install line and the doctor still speak only of Tailscale until ax35.
