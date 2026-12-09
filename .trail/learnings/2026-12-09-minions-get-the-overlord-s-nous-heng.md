---
title: "Minions get the overlord's Nous token by a held cred.renew request, not a new push kind"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_f2dfcf06
cost: { minutes: 12, tokens: 154947 }
id: l-b11779a8
scope: repo
status: active
src: agent
touches:
  - core/internal/nousauth/manager.go
  - core/internal/nousauth/minion.go
  - core/internal/nousauth/minion_test.go
  - core/internal/nousauth/refresh.go
  - core/internal/fleetd/overlord.go
---

## Decided
nousauth/minion.go holds the minion side: Pushed{access_token, expires_at} is the only Nous value that leaves the overlord (no refresh field, so it can never be sent). WaitNewer(ctx, overlordVault, have, hold) is the push: the current token at once when its expiry differs from what the minion has (zero time = joining or back), else it waits on Changed(v), which SaveTokens/ClearTokens/SaveFromOverlord close via notify. SaveFromOverlord adopts only a newer, unexpired token into the minion's own vault and egress secret (publishEgress, shared with Refresher.publish, keeps the API key in nous_api_key). StopIfExpired revokes the dead token (nous_access and the egress secret if it holds it) so model calls stop; MinionState says waiting_for_overlord / 'waiting for the overlord'. Design from Hermes agent/credential_pool_bound_refresh.py (adopt a rotation only when newer; never hand back a dead token); Hermes shares one auth file per machine, so its transport does not fit.
## Tried and ruled out
A new O2M fleet kind pushed with Link.SendTo: fleetd.go attach fans every verified message to r.subs (fleet.subscribe, the aux), so the token would leave the core in plain text; and it needs the kinds table plus overlord.go. Request replies go straight back to the requester, so a long-held cred.renew request from the minion (overlord replies from a goroutine after WaitNewer) is the transport. Piggybacking on policy.bundle/mission.mode (loose schemas) would replace their handlers and fan the token out too.
## Watch out
cred.renew and cred.renew.reply payload schemas are additionalProperties:false (core/internal/fleet/schema/payloads and schema/v1/fleet/payloads), so the fleetd wiring (cred_server.go onCredRenew nous branch, cred_client.go keepFresh nous loop) waits for a card that owns those four schema files. tokMu: SaveTokens writes refresh, expiry, then access; Current reads under tokMu.RLock so a push never pairs a new expiry with the old access token. A vault holding a live nous_refresh is the signed-in machine's: SaveFromOverlord and StopIfExpired leave it alone (Ryzen's local minion may share the overlord's vault).
