---
title: "lannet: two machines linked over a plain network, each proven by its own key"
author: factory
date: 2026-12-24
branch: sf/trellis-harness/t_f770b304
id: l-2b9fb492
scope: repo
status: active
src: agent
touches:
  - core/internal/lannet/lannet.go
  - core/internal/lannet/lannet_test.go
---

Decided (v1.5.0 ax22, design docs/v1.5.0/ax20-tailscale-optional.md section D2): core/internal/lannet/lannet.go:88 (New) builds a tailnet.Node for a plain private network. Nothing calls it yet; ax24 wires it in. Config.Port is not in the design: a machine must give the main machine's front door port (fleetd.PortFrontDoor), because Peers tries the addresses on it and lannet cannot import fleetd. An address "answers" only when it proves the pinned key, not when its port is open: after an address change another device may sit there. Peers always says Online, so a wrong key at the address still reaches Dial and comes out as tailnet.ErrImpostor.

Watch out, WhoIs (lannet.go:393): crypto/tls calls VerifyConnection BEFORE it checks the signature of the caller's certificate (readClientCertificate in handshake_server_tls13.go, Go 1.27.4). So linkTLS (lannet.go:468) notes the key together with the handshake's context, and WhoIs gives nobody while the handshake runs. Ask WhoIs only for a connection whose handshake has finished, as http.Server and LinkListen do. One caller address can hold two connections (to 4443 and to 4222): all of them must have the same key noted, else WhoIs says nobody; the machine then simply tries again.

Watch out for ax24: (1) ServerTLS and LinkListen need connections from Node.Listen; on any other listener a link hello is refused. A wrapper around the connection (the sniffing listener of core/internal/fleetd/frontdoor_tls.go) is fine: the connection is found by its two addresses. (2) the link config has no NextProtos; adding one makes http.Server drop the connection (TestLinkRoundTrip then fails with EOF). (3) an https server that knows only its own protocol names hangs up before it shows a key: Dial gives an ordinary error there, not ErrImpostor. (4) tailnet.Peer.Addr takes the first IPv4, whatever the order; so Peers leaves the silent IPv4 addresses out when only IPv6 answered. (5) go vet refuses %w on tailnet.ErrImpostor (a pointer type), hence errImpostor.

Ruled out: session tickets (every connection proves its key); refusing a second connection from one address (it would cut a browser that happens to share the port number); replacing a damaged <state>/lan/link.key (a new key is a new machine to the group, so New stops with an error).

Not done or not proven: the tests ran on Linux (WSL) only, Windows is only vetted; no race detector run. On Windows link.key is as private as the state folder, its mode bits do nothing. LocalName asks Go's resolver, which does no mDNS of its own in a build without cgo (comment in net/conf.go), so on a Linux main machine it is probably empty unless the DNS server or systemd-resolved knows the name; nobody has tried it on a real network. A stranger can hold a connection for 5 seconds at LinkListen; the number of such connections has no limit.
