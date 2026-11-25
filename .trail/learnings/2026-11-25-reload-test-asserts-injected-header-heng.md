---
title: Reload test asserts injected header
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_07bdbc94
cost: { minutes: 14, tokens: 42339 }
id: l-f4dd00c5
scope: repo
status: active
src: agent
---

## Decided
The hot-reload test captures the upstream Authorization header and asserts it equals the vault value with the profile scheme; the provider route body cap is 4 KiB like its siblings.
## Watch out
A status-only check passes even with a broken profile because the test client dials the loopback upstream whatever the host. Assert on the header the upstream saw.
In the code: egress/reload_test.go, fleetd/frontdoor_provider.go.
