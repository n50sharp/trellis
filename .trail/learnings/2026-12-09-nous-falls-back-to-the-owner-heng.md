---
title: "Nous falls back to the owner's API key on the overlord and the push carries it to minions"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_b6e6995a
cost: { minutes: 22, tokens: 340818 }
id: l-6e81e202
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/ops_nous_test.go
  - core/internal/nousauth/fallback_test.go
  - core/internal/nousauth/fallback.go
  - core/internal/fleetd/ops.go
  - schema/v1/core-api.json
  - core/internal/nousauth/manager.go
  - core/internal/nousauth/minion.go
  - core/internal/nousauth/refresh.go
  - aux/packages/mission/static/welcome.mjs
  - core/internal/fleetd/nous_push_test.go
---

Decided: core/internal/nousauth/fallback.go Fallback.Check is the only code that moves the overlord off the Nous subscription. It runs when the refresher's state is expired (N1d Refresher.end) or core.toml [nous] auth = "api_key" (ModeFromConfig). With a key (nous_api_key, else an egress secret that holds a non-JWT that is not the access token) it revokes nous_refresh and nous_expires_at, rotates the egress secret (minionEgressName: provider.nous or legacy nous) to the key and stores the key as nous_access with NO expiry, then notify(v). So the unchanged N1e push (cred_server onNousWait -> Current/WaitNewer) hands the key to every minion and SaveFromOverlord adopts it (zero expiry = newer). Without a key, stopAgents revokes nous_access, nous_refresh and the egress secret when it holds the dead token (expiry kept as the record), so egress has nothing to send: no 401 loop. Lock order rf.mu then tokMu, same as Refresh/Manager.save. api_key mode also sets the refresher to expired with KeyChosenMessage, so Refresh returns ErrSessionEnded before the portal; switching back needs a new sign-in (Refresher.SignedIn clears it).
Decided: fleet.status gets nous (nousauth.Report) plus degraded lines what "nous" / "nous_plan" (fleetd ops.go fillNous). fillNous reads ONLY a cache: vault.Use writes LastUsed and appends secret_used, and MinionState reads the expiry with Use, so no report may be built in the reply (design 6.1). The cache is filled by nousStatusLoop (every 30 s and on nousauth.Changed), started by the first fleet.status read and ended at Close through nousCtx.
Decided: the plan-limit line comes from K3's pool through its fallback ledger events (budget.Pool.bench: from "nous:<secret>", reason starting "plan_window", until); nousauth.PlanWatch.Scan reads them with ledger.Writer.Query (indexed, AfterSeq; the first scan looks back budget.MaxPlanCooldown so a restart still finds the window). fleetd reaches the ledger through cfg.Ledger type-asserted to nousauth.LedgerQuery.
Taken from Hermes (MIT): agent/primary_auth_fallback.py primary_auth_failure_from_exc (only a dead login falls back; a plan/quota limit never says sign in again; the sign-in reason leads the fallback line) and agent/plan_limits.py (cached data only, a failure means no line). pi: nothing fits (no Nous fallback or plan-limit code in @earendil-works/pi-*).
Ruled out: reading the K3 pool directly (egress.Handler.pool is unexported and the handler is not reachable from fleetd without editing serve_egress.go / frontdoor_provider.go, outside this card); a JWT check to spot the fallback in a status (needs the secret value); a new pushed field for the key (nousauth.Pushed is enough and minion code stays untouched).
Watch out: the watch starts on the first fleet.status read, not at boot (overlord.go startNousRefresh is outside this card's files). One line there, r.nousWatch(), would start it at boot. A plan window benches the credential NAME in the pool, so after a switch to the API key the same egress secret stays benched until the plan reset. onKey is metadata only (access live, no expiry, no refresh): a subscription token pushed without an expiry would read as the key. schema/v1/core-api.json was not regenerated for the new nous field (additive; outside this card).
