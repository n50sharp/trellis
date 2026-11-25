---
title: policy publish and apply
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_6d86c5f5
cost: { minutes: 16, tokens: 128781 }
id: l-54bf73b7
scope: repo
status: active
src: agent
touches:
  - core/internal/audit/audit.go
  - core/internal/fleetd/objects.go
  - core/internal/fleet/schema/payloads/policy.bundle.json
---

Decided: publish signs with the realm seed read from <state>/realm/realm.key (Identity has no raw sign); the signature is an artifact of kind policy whose key id is the realm fingerprint, trust on the minion comes from the pin's realm_pub. Store.Save numbers versions itself, so a minion uses Store.SaveAs (current.go) to keep the overlord's number. Ruled out: editing versions.go (not owned). Watch out: policySendObject in policy_push.go is a test seam because SendObject needs the NATS stream (ensureNode); applyBundle returns an error only when the blob is missing (redelivery), all other failures append policy_applied refused.
