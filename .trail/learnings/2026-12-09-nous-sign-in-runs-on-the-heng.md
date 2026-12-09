---
title: "Nous sign-in runs on the overlord with Kheira's own client id and keeps tokens only in the vault"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_cb8120c0
cost: { minutes: 15, tokens: 172088 }
id: l-ecdd7d4c
scope: repo
status: active
src: agent
touches:
  - core/internal/nousauth/nousauth_test.go
  - core/internal/fleetd/frontdoor_nous.go
  - core/internal/fleetd/frontdoor_nous_test.go
  - core/internal/fleetd/frontdoor_setup.go
  - core/internal/nousauth/manager.go
  - core/internal/nousauth/nousauth.go
  - core/internal/fleetd/frontdoor_provider.go
  - core/internal/vault/vault.go
  - core/internal/fleetd/canvas.go
---

Decided: core/internal/nousauth does the OAuth device-code flow against portal.nousresearch.com (RequestDeviceCode, PollToken, Manager.Start/Status/SignOut) and the overlord front door exposes it as POST /ops/setup/nous/start, GET /ops/setup/nous/status, POST /ops/setup/nous/signout (core/internal/fleetd/frontdoor_nous.go, registered in setupRoutes). The client id comes from core.toml [nous] client_id (nousauth.ClientIDFromConfig); the default KHEIRA_NOUS_CLIENT_ID_PLACEHOLDER is refused with 'Nous sign-in is not set up yet (Kheira has no Nous client id); use an API key' before any network call. Tokens go only to the vault, node scope: nous_access, nous_refresh, nous_expires_at (SaveTokens rotates when present; ClearTokens revokes). The token poll runs in a background goroutine per Runtime (nousManagers sync.Map), never inside the request; status never carries a token value. Core calls the portal with its own proxy-less http.Client (directHTTP), not through egress (N1a). Reused from Hermes (MIT): hermes_cli/auth_device_flow.py _request_device_code and _poll_device_token_generic (pending, slow_down, edge back-off with Retry-After, 60s cap, deadline), auth_constants.py (portal URL, inference:invoke scope, device-code grant type), auth_nous.py (x-vercel-mitigated checkpoint on 403/429), web_server_oauth.py (start route publishes the code, a poller drains it in the background). Tried and ruled out: Hermes's fixed 1s poll and slow_down +1s; Kheira waits the returned interval and adds 5s per RFC 8628 3.5. pi-ai has device-code flows only for GitHub Copilot and xAI (TypeScript), not Nous. Never ship the Hermes client id (impersonation); nousauth_test TestNoSourceHoldsHermesClientID scans every Go file in core. Watch out: front-door POSTs must carry Content-Type application/json or canvasSameOrigin refuses them with 403 (the first test run failed on a bodiless POST); minions answer 403 'sign in on the overlord' (nousGuard checks Role == RoleMinion, since some runtimes have an empty Role). Refresh/rotation is N1d, passing the token to minions N1e, the Welcome button N1c, egress use and fallback N1f: nothing reads nous_access yet, so no agent can reach it.
