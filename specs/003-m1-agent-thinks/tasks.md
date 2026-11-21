# Tasks 003 (each task = one factory card; T026 and T027 on t3-agy, every other card on t3-claude, owner 2026-11-21)

## Wave 0 (orchestrator, on main before any card)
- [x] O3 Vendored Pi 1.5.2 tarballs (`aux/vendor/pi/`, pnpm overrides, lockfile), skeleton packages
  `@trellis/tools`, `@trellis/agent-runtime`, `@trellis/cli`, `aux/spikes/x1-pi-socket`; event kinds
  `secret.used`, `secret.changed`, `proc.signaled`; contract `schema/v1/aux-api.json`.

## Wave 1
- [x] S4 Spike X1: pi-ai `anthropic-messages` and `openai-completions` over a fetch on a Unix socket and a named pipe, streaming + tool calls; `docs/spikes/X1-pi-socket.md` (E06-S06, E19-S02)
- [x] T022 `core/internal/vault` + `trellisd ctl secret put/list/rotate/revoke` + `secret.list` API (E19-S01, S03)
- [x] T023 `core/internal/egress` + `net.request` over HTTP on the core endpoint, `egress.toml`, policy, injection, streaming, redaction (E19-S02, S04)
- [x] T024 `proc.launch` / `proc.signal` / `proc.list` for `kind: agent` with the agent bus binding (E05-S01, E27-S01)
- [x] T025 `@trellis/tools`: registry, built-in tools, workspace containment, loop guard (E04-S01, S02, S04)

## Wave 2
- [x] T024b core: agent bus brokered by the core (`bus.attach` / `bus.connect` relay), drop the bus socket bind; fix T024 Windows job test and endpoint release race (t3-claude; gates T026, T027)
- [ ] T026 `@trellis/agent-runtime` (`trellis-agent`): pi-agent-core loop, models via core socket, tools, ledger first, caps, error classes, usage/cost, model catalog (E06-S05, S06, E04-S03, E20-S01, S03, S04)
- [x] T027 `aux-node` `aux.v1` local API + agent bus server (E06-S01, E05-S01, E27-S01)

## Wave 3
- [ ] T028 `@trellis/cli` (`trellis`): chat, sessions, models, agent control, `--json` (E06-S01, E06-S05, E27-S01)
- [ ] T029 End-to-end acceptance: the eight spec-003 scenarios on Linux and Windows

## Carried from sprint 2
- The real aux bundle packager must ship `@trellis/aux-sdk` (and any `.ts` dependency under `node_modules`) as JS:
  Node refuses to strip types under `node_modules`. The e2e does it with `module.stripTypeScriptTypes`
  (core/e2e/e2e_test.go `stripSDKTypes`). Applies to T026/T027 bundles and T029.
- Windows `core/internal/api` tests dial a Unix socket (7 fail on Windows): fix in T023 (it owns the endpoint
  change) by dialing the named pipe on Windows.
- `@trellis/aux-sdk` CoreClient tests (sprint 2, T008) listen on a Unix socket in the temp dir: 8 fail on Windows
  with `listen EACCES` (Ryzen run 2026-11-21 during T027), and the errors-drift test needs `schema/v1` next to the
  package. Use a named pipe on Windows like aux-node's tests do; fix in T028 (it owns aux-sdk client changes) or T029.
