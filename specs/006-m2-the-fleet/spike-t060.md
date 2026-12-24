# Spike T060: footprint of tsnet + embedded NATS in trellisd (spike L1, network half)

Run by the orchestrator, 2026-11-22, on the Linux overlord box (go1.27.4, linux/amd64 host; Windows binaries
cross-built). Throwaway programs in `~/.hermes/cache/scratch/spike60` (not in the repo).
Versions: `tailscale.com` v1.104.7, `github.com/nats-io/nats-server/v2` v2.15.3.

## Binary size (CGO_ENABLED=0, -trimpath, -ldflags "-s -w")

| Program | linux/amd64 | windows/amd64 |
|---|---|---|
| empty main (baseline) | 1.4 MiB | 1.6 MiB |
| + tsnet only | 19.1 MiB (+17.7) | 19.4 MiB (+17.8) |
| + nats-server only | 16.1 MiB (+14.7) | 13.2 MiB (+11.6) |
| + both | 27.1 MiB (+25.6) | 24.5 MiB (+22.9) |
| current `trellisd` (main, stripped) | 13.7 MiB | 13.9 MiB |
| **estimated `trellisd` with both** (shared deps overlap a little, so this is an upper bound) | **about 39 MiB** | **about 37 MiB** |

Target (architecture 3.5): core binary at most 80 MB. **Pass, with about 40 MB headroom.**
(The 20.3 MiB figure quoted in the sprint-5 report was the unstripped build.)

## Start time and memory (Linux, in-process)

| Measure | NATS + JetStream | tsnet | both |
|---|---|---|---|
| ready / started | 30 ms to `ReadyForConnections` | 175 ms to `Start()` returning (backend up, NeedsLogin: no auth key used) | 194 ms |
| idle RSS (whole test process) | 28 MiB | 33 MiB | 38 MiB |

Not measured here: tsnet after a real login (DERP + netmap, adds memory with peer count), JetStream under load,
Windows RSS, and the power-cut durability test (spike N S8). Those need an auth key and the Windows host.

## Dependencies and licences

| | non-stdlib packages compiled in | modules in graph | licence |
|---|---|---|---|
| tsnet | 362 | 610 | BSD-3-Clause |
| nats-server | 57 | 25 | Apache-2.0 |
| both | 390 | 619 | both |
| core today | | 33 | |

tsnet is the large supply-chain addition (wireguard-go, gvisor netstack, tailscale internals). It is pinned
third-party code and does not count in the core size budget (architecture 4.3 rule 4), but it widens what a
dependency update can change in the root process. Mitigation: pin exact versions in `go.mod`, update only by a
dedicated card with a changelog read, and keep `govulncheck` in CI.

## Alternative checked and rejected: use the host's own tailscaled (LocalAPI) instead of tsnet

`tailscale.com/client/local` is 8.2 MiB and 129 packages, and on this box it answered `Status` and
`WhoIs(100.64.0.12)` -> `ngom-ryzen5800x`, `owner@example.com` correctly. It is smaller, but it breaks ADR-009 and
the coexistence rule (architecture section 3, E34-S01): the node key would be the machine's shared one, any local admin
process could speak as the node, Trellis would depend on the host's Tailscale setup, and the overlord's
listeners would sit on a host interface. **Keep tsnet (ADR-009 stands).** The owner's decision to use the current
tailnet fits it: each Trellis install joins that tailnet as its own extra node with its own tag.

## Recommendations

1. **ADR-002 and ADR-009 stand as written**: NATS server in-process in the overlord core, tsnet node in every core.
   The numbers give no reason for a sidecar.
2. **Core size budget**: third-party code does not count, so the spike does not by itself force a raise. The M2
   core components to be written (K8 fleet link, K9 front door, K12 realm, K13 registry and join, K14 NATS
   authenticator, envelope signing) are estimated (not measured) at 6,000 to 10,000 first-party lines, which would
   take the core from 24,899 to about 31,000-35,000, under the 40,000 ceiling. Raise in owner-approved steps when
   a merging card crosses the current number, as in M1; first expected raise in sprint 6.
3. **Next gate before sprint-6 network cards**: spikes N S1/S2 (tags and `WhoIs` on tsnet nodes) need tags in the
   tailnet policy and an auth key, which only the tailnet admin can create.
