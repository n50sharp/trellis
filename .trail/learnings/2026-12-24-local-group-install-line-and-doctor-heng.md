---
title: Local group install line and doctor (ax35)
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_1008ca00
cost: { minutes: 18, tokens: 165365 }
id: l-884d9546
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/fleet_test.go
  - core/internal/fleetd/invite_test.go
  - core/internal/fleetd/invite.go
  - core/cmd/trellisd/fleet.go
  - core/internal/fleetd/ops.go
  - packaging/get/install.sh
  - core/internal/lannet/lannet.go
---

Decided: the install-line builder takes the group kind from RealmStatus.Network (core/internal/fleetd/invite.go:90), so node invite and the Team page get the same line; doctor takes it from core.toml network (core/cmd/trellisd/fleet.go:566), so it works with the core stopped. In a local group no auth key is read; net and overlord_addr are added last with omitempty, which keeps a Tailscale join line byte for byte (guard: TestBuildInstallLineTailscaleKeys). getBase (invite.go:200) answers plain http from the address, never FrontURL.
Decided: a main machine with no address in its ranges gets its NAME in RealmStatus.Addr (addrOf falls back to Peer.Host), so the builder refuses a non-IP address (invite.go:127) instead of putting a name into overlord_addr. This third message is not in the design.
Ruled out: naming the switch in 'not used in a group on a local network' - the doctor line must not hold the word tailnet, and --tailnet-policy does.
Watch out: fleet.doctor returns nothing in a local group (core/internal/fleetd/ops.go:331): a new check that is not about Tailscale must go above that return or outside Runtime.Doctor.
Watch out: a Linux line is refused until packaging/get/install.sh holds the whole line '# kheira-local-network 1' (card ax32). Not done here: install.sh and install.ps1 still require authkey, so a local line cannot join until ax31/ax32. --get-url still wins over the address.
Watch out (read, not run): with two local_subnets, overlord_addr is one address, the first IPv4 by range order (lannet Node.Self, core/internal/lannet/lannet.go:174); a machine that only reaches the other range cannot download from it.
