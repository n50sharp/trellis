---
title: "UI flow wiring tests: in-memory fleet pair, term.run needs an agent"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_35e9a59c
cost: { minutes: 6, tokens: 112724 }
id: l-af8f5684
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/mission.go
  - core/internal/fleetd/frontdoor_setup_test.go
  - core/cmd/trellisd/pane.go
  - core/cmd/trellisd/serve_egress.go
---

Decided: ui_wiring.test.ts joins an overlord and a minion startServices through two FakeCore objects whose fleet.send delivers to the peer's subscriptions; 'wired once' is asserted as exactly one terminal.out (overlord) and one terminal.run (minion) subscription because ESM functions cannot be spied. Go ui_wiring_test.go runs serve as overlord on FakeNet with a login-aware node wrapper (owner_login in [fleet]) and --egress inside the temp dir (default /etc/trellis is not writable). Ruled out: asserting a term.run forbid decision in the unprivileged test: term.Run looks up the agent in accounts (OS users) before policy, so it answers E_BAD_REQUEST unknown agent; the forbid path is in internal/term tests and the privileged suite. Watch out: node --test strips types only, so no TS parameter properties in test classes.
