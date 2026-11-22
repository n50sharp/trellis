# Tasks 006, sprint 6 (each task = one factory card; builders t3-claude and t3-agy)

## Wave 0 (orchestrator, on main before any card)
- [x] T060 spike: tsnet + in-process NATS footprint (`spike-t060.md`, ADR-002/009 addendum)
- [x] O6 pin `tailscale.com` v1.104.7, `nats-server/v2` v2.15.3, `nats.go` v1.56.0 in `core/internal/deps`;
  event kinds `realm_created`, `role_change`, `realm_conflict`, `peer_rejected`, `node_health`; spec and tasks 006;
  tailnet tags, grants and test auth key (owner, verified)

## Wave 1 (parallel, disjoint files, no API or trellisd edits)
- [x] T061 [claude] core `realm` and `registry`: realm identity once (id, Ed25519 realm key in the vault dir,
  epoch 1), role file and explicit role change, minion pin store with highest epoch, epoch and realm fence, second
  overlord state machine (active, standby, refused, demoted), two-signer detector; minimal node registry
  (E11-S01..S04)
- [x] T062 [agy] core `tailnet`: interface, tsnet implementation, fake; find overlord by tag and pin; cached
  overlord reconnect order (E09-S01, E09-S02)
- [x] T063 [agy] core `netpolicy`: shipped tailnet policy template with tests, policy-file checker, live
  reachability probe for doctor with exact fixes (E09-S03)
- [x] T064 [claude] core `natsx`: in-process JetStream server on an injected listener, tailnet-identity
  authenticator, per-node permissions, per-minion durable command streams with sync writes and dedupe window,
  hard-kill durability test (E12-S05 server half)
- [x] T065 [claude] core `fleet`: fleet kind table and payload schemas, Link (send, request-reply, broadcast,
  subscribe) with Seal/Open on every message, loud rejection, receiver dedupe, SQLite outbox (E12-S05 client half,
  E12-S06, E12-S08)

## Wave 2
- [x] T066 [agy] heartbeat: minion sender (core-only, 15 s), overlord tracker, `node_health` (E18-S02)
- [x] T067 [claude] trellisd wiring: role config, tsnet start, realm, NATS on the overlord, fleet link and discovery
  loop on the minion, overlord probe loop; `trellisd role|realm|node` commands; `fleet.*`, `realm.status` on the
  core API; doctor check (all sprint-6 stories, wiring)

## Wave 3
- [x] T069 [claude] plug heartbeat into trellisd (fleetd.Config.Heartbeat hook; node health in fleet.status)
- [x] T068 [agy] `e2e006` privileged suite: scenarios 1 to 11 with the overlord on Linux and minions on Windows
  (ryzen, LocalSystem) and Linux (LXD), real tailnet; orchestrator runs it

## Carried
- Sprint-4 and sprint-5 suites stay green (`scripts/ci.sh`, `scripts/e2e004*`, `scripts/e2e005*`).
- [x] Owner: overlord-to-overlord grant on tcp 4443 and overlord test key (done and verified 2026-11-22).

## Wave 4 (follow-ups from the first real-tailnet run, docs/e2e006-linux.txt)
- [x] T071 [claude] e2e006 S05: replayed epoch-1 frame is never refused (stale_epoch counter 0)
- [x] T072 [agy] e2e006 S06: second-overlord scenario minion link never comes up (60 s timeout)
- [x] S11 probe: tsnet's "connection was refused" is allowed-by-policy (fixed on main, beda8e4)
- [ ] T073 [claude] build trellisd with -tags ts_omit_peerapiserver everywhere (S08: Tailscale peer API was the minion's only open port; S08 passes with the tag on the real tailnet)
