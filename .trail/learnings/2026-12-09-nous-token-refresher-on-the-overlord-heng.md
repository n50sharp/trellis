---
title: "Nous token refresher on the overlord: one refresh at a time, write-back before use"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_fd7bece0
cost: { minutes: 28, tokens: 251239 }
id: l-89518853
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/frontdoor_nous_test.go
  - core/internal/nousauth/nousauth.go
  - core/internal/nousauth/nousauth_test.go
  - core/internal/nousauth/refresh_test.go
  - core/internal/nousauth/refresh.go
  - core/internal/fleetd/frontdoor_provider.go
  - core/internal/fleetd/frontdoor_nous.go
  - core/internal/fleetd/overlord.go
  - core/internal/vault/vault.go
  - core/internal/nousauth/manager.go
---

## Decided
- core/internal/nousauth/refresh.go Refresher is the only code that redeems the Nous refresh token. Started from fleetd/overlord.go startNousRefresh (overlord only, retried on the probe tick until trellisd serve has set providerBackend) and attached to the sign-in Manager with Manager.SetRefresher (atomic: the front door already serves when the vault appears). It loops only while signed in; Manager.run calls Refresher.SignedIn after a new sign-in.
- Timing from Hermes hermes_cli/nous_auth_keepalive.py: tick = lifetime/4 in [60 s, 15 min]; refresh when the token would not outlive tick + 120 s skew (_refresh_horizon_seconds). Refresh call and error classes from Hermes hermes_cli/auth_nous.py _refresh_access_token: x-nous-refresh-token header, grant_type refresh_token; 5xx/429/Vercel checkpoint keep tokens and back off (nextBackoff, Retry-After); invalid_grant, invalid_token, refresh_token_reused, any 'reuse' description, 401/403 without code -> Refresher.end: revoke nous_refresh, state expired, Manager.Status shows it; never retried.
- Order (write-back before use): SaveTokens now writes nous_refresh, then nous_expires_at, then nous_access; only then publish() rotates the egress secret (provider.nous, else legacy nous, else creates provider.nous) to the JWT. Before the first rotation publish() copies a non-JWT egress value to nous_api_key; nous_api_key is never overwritten.
- One at a time: Refresher.mu in-process (also taken by Manager.save and SignOut so a refresh with the old token never overwrites a new sign-in or a sign-out), plus an O_EXCL claim file <stateDir>/nous-refresh.claim across cores. After taking the claim, Refresh re-reads nous_expires_at so a core that waited does not refresh again.
- Default client id is Hermes's hermes-cli (owner, Cheng 9 Dec); core.toml [nous] client_id overrides; Kheira keeps its own sign-in and vault tokens so it never shares a refresh token with Hermes.
- core/internal/nousauth/refresh.go Refresher has Now (token clock) and Sleep (tick and back-off waits) fields; plan() uses r.client().now(), never time.Until. refresh_test.go drives it with fakeClock from nousauth_test.go, whose Sleep advances virtual time at once, and the fake portal rotPortal reads the same clock for issue and expiry. The tests use the real Hermes timing (1 h tokens, 15 min tick, 120 s skew) and assert the access-token life left at each refresh is in (0, tick+skew].
- Loops stop deterministically: startLoop cancels from OnUse after n refreshes. The claim-held case uses the unexported onClaimWait hook to prove the refresher is waiting, instead of a fixed sleep.

## Tried and ruled out
- A plain Manager.Refresh field: racy, the front door serves before the vault exists. Calling OnUse from syncEgress: it is a test hook for the post-refresh hand-off only.
- First version used 3 s tokens on the real clock with 1 s skew: it failed once on Ryzen under load (TestRefresherRefreshesBeforeExpiry 3.15 s) and passed on rerun. Do not reintroduce real-time lifetimes.

## Watch out
- The claim is broken after 2 min (claimTTL) as stale; a refresh must stay under that (HTTP timeout 30 s).
- nous_expires_at is RFC3339 (seconds): refresh can come up to 1 s early, never late.
- Egress rotation failure is logged and retried at the next refresh; the vault tokens are already safe.
- Sign-out does not put the API key back into the egress secret: that fallback is N1f.
- The claim-file wait (claimPoll, claimTTL against the file mtime) stays on real time on purpose: the claim is shared with other processes. Only the token clock is injectable.
- fakeClock.Sleep returns ctx.Err(), so a cancelled loop ends on its next wait.
