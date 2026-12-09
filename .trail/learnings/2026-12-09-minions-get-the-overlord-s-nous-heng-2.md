---
title: "Minions get the overlord's Nous token by a held cred.renew request, not a new push kind"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_f2dfcf06
cost: { minutes: 1, tokens: 2580 }
id: l-6fed979f
scope: repo
status: active
replaces: l-b11779a8
src: agent
touches:
  - core/internal/fleetd/nous_push_test.go
---

## Decided
The overlord is the only machine that holds and refreshes the Nous sign-in. nousauth/minion.go: Pushed{access_token, expires_at} is the only Nous value that leaves it (no refresh field, so it can never be sent). Transport is Kheira's own cred.renew channel (T081): a minion keeps one cred.renew request with nous_have open (fleetd cred_client.go nousLoop, one per session). cred_server.go onCredRenew sends requests carrying nous_have to onNousWait, which answers from its own goroutine: nous_have empty (joining or back) gets nousauth.Current at once; otherwise nousauth.WaitNewer holds until the overlord's expiry differs (SaveTokens/ClearTokens notify) or NousHold (4 min) passes, then replies {ok, nous:{access_token, expires_at}} with no credential. The minion adopts it with SaveFromOverlord (newer and unexpired only, own vault plus egress secret) and sends back the expiry it got even when not adopted, so it never spins. startNousExpiryWatch (once per runtime, also while the link is down) calls StopIfExpired at expiry, which revokes nous_access and the egress secret: model calls stop with 'waiting for the overlord' (MinionState), no 401 loop. The schemas got an optional nous object on cred.renew.reply and an optional nous_have string on cred.renew (both copies: core/internal/fleet/schema/payloads and schema/v1/fleet/payloads). Design from Hermes agent/credential_pool_bound_refresh.py (adopt a rotation only when newer; never hand back a dead token); Hermes shares one auth file per machine, so its transport does not fit.
## Tried and ruled out
A new O2M fleet kind pushed with Link.SendTo: fleetd.go attach fans every verified message to r.subs (fleet.subscribe, the aux), so the token would leave the core in plain text; request replies go straight back to the requester. Putting the credential in the Nous reply too: ExtendCred would move the server's recorded expiry while renewLoop keeps the older cred.json; renewal stays renewLoop's job. Keeping the minion's Request inside its goRun goroutine: Close would wait out the overlord's hold, so nousRequest runs it in its own goroutine and returns on ctx.Done.
## Watch out
The Nous vault is providerBackend (process global, trellisd serve). nousVaults (sync.Map *Runtime -> vault) overrides it per runtime so one test process can run an overlord and several minions; with no vault the minion sends no Nous waits at all (TestS7RequireCredTokenAndRenewal counts every cred.renew). A vault holding a live nous_refresh is the signed-in machine's: SaveFromOverlord and StopIfExpired leave it alone (Ryzen's local minion n-local may share the overlord's vault). tokMu keeps Current from pairing a new expiry with the old access token. Showing 'waiting for the overlord' on the minion's status page needs ops.go (not this card); the log line and MinionState carry it now. Tests: core/internal/fleetd/nous_push_test.go.
