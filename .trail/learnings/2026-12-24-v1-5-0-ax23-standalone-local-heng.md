---
title: "v1.5.0 ax23: standalone local-network CA and page certificate"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_20af08aa
id: l-f6024d1d
scope: repo
status: active
src: agent
touches:
  - core/internal/lannet/cert.go
  - core/internal/lannet/cert_test.go
  - docs/v1.5.0/ax20-tailscale-optional.md
---

Added core/internal/lannet/cert.go and core/internal/lannet/cert_test.go implementing docs/v1.5.0/ax20-tailscale-optional.md section D5.

Decided:
- Standard library only; no dependency on lannet.go so ax22 and ax23 build independently.
- Authority (core/internal/lannet/cert.go:218 createCA): ECDSA P-256, 10 years, CN 'Kheira (<name>)', IsCA=true with MaxPathLen=0 and MaxPathLenZero=true, ExtKeyUsage=[ServerAuth] only, PermittedDNSDomainsCritical=true with PermittedDNSDomains=[name, name+'.local'] and PermittedIPRanges from validated subnets. Rejects empty, localhost, *.localhost, IP-literal names (validateName :323) and subnets covering 127.0.0.1 or ::1 (validateSubnets :334).
- Page certificate (core/internal/lannet/cert.go:245 issueLeaf): ECDSA P-256, 397 days, ExtKeyUsage=[ServerAuth] only, SANs for the machine names and filtered non-loopback in-subnet addresses. Renews in Ensure (:96) when missing, when <=30 days remain, or when filtered sorted addresses changed.
- Persists ca.key (0600), ca.crt (0644), page.key (0600), page.crt (0644), and page.json (0600, addr_changed_from/addr_changed_at) atomically under <stateDir>/lan/ so restarts keep both the authority and the current page certificate fingerprint plus LastChange.
- Serves the leaf through GetCertificate (:135) guarded by sync.RWMutex so renewed certificates take effect on the next TLS handshake with no restart. PageFingerprint (:152) hashes leaf DER SHA-256; AuthorityFingerprints (:163) returns CA SHA-256 and SHA-1, all uppercase hex in space-separated groups of four (formatGroupedHex :425). CertFile (:169) writes ca.crt (never the key) and returns its PEM bytes.

Ruled out:
- Silently regenerating the CA when ca.key or ca.crt is missing alone: loadOrCreateCA (:194) returns an error instead so an existing trusted root is never accidentally replaced.
- Duplicate formatGroupedHex helper in cert_test.go (failed vet with redeclared symbol on commit 32796eea); cert_test.go now calls the helper from cert.go.
- Recording LastChange on initial leaf creation or pure address additions: only records firstRemovedAddr (:314) when a previous certificate existed and an old address disappeared.

Watch out:
- Edge, Safari on iOS, and Chrome on Android have NOT been tested with critical IP-range NameConstraints; if a real browser rejects them, only the PermittedIPRanges line in createCA (:218) changes.
- core_size rose from 57203 to 57670 (+467 lines, budget/ceiling 60000).
- Not done here (other cards): lannet.go link layer (ax22), frontdoor/runtime wiring (ax24), /ca.crt + /ca.json + /ops/setup fields (ax26), device trust installation (ax31/ax32).
