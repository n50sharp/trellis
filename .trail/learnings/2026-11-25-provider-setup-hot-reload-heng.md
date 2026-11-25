---
title: Provider setup hot reload
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_07bdbc94
cost: { minutes: 9, tokens: 90354 }
id: l-73ef2fdf
scope: repo
status: active
src: agent
---

Decided: fleetd cannot import egress (egress->api->fleetd cycle), so fleetd.ProviderBackend carries Upsert/Show funcs built in cmd/trellisd/serve_egress.go (providerBackend) and set via fleetd.SetProviderBackend (package global, main.go not owned). egress.UpsertProfile rewrites only its own [profile.x] section; Handler.SetProfiles swaps profiles under a RWMutex. Watch out: the end-to-end egress call is tested in egress/reload_test.go, not in fleetd tests (cycle).
