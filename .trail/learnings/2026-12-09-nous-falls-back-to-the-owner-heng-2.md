---
title: "Nous falls back to the owner's API key on the overlord, the push carries it to minions, and the lines go out as degraded entries"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_b6e6995a
cost: { minutes: 5, tokens: 17056 }
id: l-a7101dfb
scope: repo
status: active
replaces: l-6e81e202
src: agent
touches:
  - aux/packages/mission/static/welcome_nous.test.mjs
  - core/internal/fleetd/ops.go
  - core/internal/nousauth/fallback.go
  - schema/v1/core-api.json
  - aux/packages/mission/static/welcome.mjs
---

Decided: core/internal/nousauth/fallback.go Fallback.Check is the only code that moves the overlord off the Nous subscription. It runs when the refresher's state is expired (N1d Refresher.end) or core.toml [nous] auth = "api_key" (ModeFromConfig). With a key (nous_api_key, else an egress secret that holds a non-JWT that is not the access token) it revokes nous_refresh and nous_expires_at, rotates the egress secret (minionEgressName: provider.nous or legacy nous) to the key and stores the key as nous_access with NO expiry, then notify(v). So the unchanged N1e push (cred_server onNousWait -> Current/WaitNewer) hands the key to every minion and SaveFromOverlord adopts it (zero expiry = newer). Without a key, stopAgents revokes nous_access, nous_refresh and the egress secret when it holds the dead token (expiry kept as the record), so egress has nothing to send: no 401 loop. Lock order rf.mu then tokMu, same as Refresh/Manager.save. api_key mode also sets the refresher to expired with KeyChosenMessage, so Refresh returns ErrSessionEnded before the portal; switching back needs a new sign-in (Refresher.SignedIn clears it).
Decided: fleet.status keeps its shape; the Nous lines go into degraded[] as what "nous" (fallback, agents stopped, sign in again, minion "waiting for the overlord") and "nous_plan" (plan limit), via fleetd ops.go fillNous. A typed nous field was tried and ruled out: core/internal/api/gen TestCoreAPISchemaMatchesGenerated fails until schema/v1/core-api.json is regenerated, and that file is outside this card. The structured nousauth.Report stays in the watch cache (nousStatusWatch.report, used by ops_nous_test.go). fillNous reads ONLY that cache: vault.Use writes LastUsed and appends secret_used, and MinionState reads the expiry with Use, so no report may be built in the reply (design 6.1). The cache is filled by nousStatusLoop (every 30 s and on nousauth.Changed), started by the first fleet.status read and ended at Close through nousCtx.
Decided: the Welcome page (aux/packages/mission/static/welcome.mjs nousNoticeLines, #nous-notice) reads those lines from GET /mission/api/machines (overlord row degraded[]), shown in both modes; the core writes the words, the page only shows them. The expired copy is now "Nous sign-in expired: sign in again" with the Sign in button. A minion's page never fetches them.
Decided: the plan-limit line comes from K3's pool through its fallback ledger events (budget.Pool.bench: from "nous:<secret>", reason starting "plan_window", until); nousauth.PlanWatch.Scan reads them with ledger.Writer.Query (indexed, AfterSeq; the first scan looks back budget.MaxPlanCooldown so a restart still finds the window). fleetd reaches the ledger through cfg.Ledger type-asserted to nousauth.LedgerQuery.
Taken from Hermes (MIT): agent/primary_auth_fallback.py primary_auth_failure_from_exc (only a dead login falls back; a plan/quota limit never says sign in again; the sign-in reason leads the fallback line) and agent/plan_limits.py (cached data only, a failure means no line). pi: nothing fits (no Nous fallback or plan-limit code in @earendil-works/pi-*).
Ruled out: reading the K3 pool directly (egress.Handler.pool is unexported and the handler is not reachable from fleetd without editing serve_egress.go / frontdoor_provider.go, outside this card); a JWT check to spot the fallback in a status (needs the secret value); a new pushed field for the key (nousauth.Pushed is enough and minion code stays untouched).
Watch out: the watch starts on the first fleet.status read, not at boot (overlord.go startNousRefresh is outside this card's files). One line there, r.nousWatch(), would start it at boot. A plan window benches the credential NAME in the pool, so after a switch to the API key the same egress secret stays benched until the plan reset. onKey is metadata only (access live, no expiry, no refresh): a subscription token pushed without an expiry would read as the key.
