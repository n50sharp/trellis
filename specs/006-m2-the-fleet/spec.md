# Spec 006, sprint 6: a minion can find and talk to the overlord

Milestone: MVP-M2, the fleet (plan: `specs/006-m2-the-fleet/plan.md`). Sprint 6 of 5 in M2. 52 points.
Stories: E09-S01, E09-S02, E09-S03; E11-S01, E11-S02, E11-S03, E11-S04; E12-S05, E12-S06, E12-S08; E18-S02.
Gate passed: spike T060 (`spike-t060.md`): tsnet and in-process NATS fit (trellisd about 39 MiB).

## Outcome
An overlord core and a minion core on two machines of the owner's tailnet find each other by tag, prove the realm,
and exchange signed messages over an outbound-only NATS channel that loses nothing on a power cut. A minion that
goes offline queues its messages and drains them in order. The overlord knows within 45 s when a minion is gone.
Two overlords never both command the fleet.

Not in this sprint: the no-click join (E12-S01, sprint 7), retagging pending to minion, scopes, credentials,
dashboard pages. Sprint 6 registers a minion by an explicit admin command instead (decision 2).

## Environment (owner decisions 2026-11-22)
- The owner's current tailnet `taile6e66b.ts.net`. Tags `tag:trellis-overlord`, `tag:trellis-minion`,
  `tag:trellis-pending` exist; grants: owner devices reach everything, pending and minion reach only the overlord on
  tcp 443, 4443, 4222 (`tailnet-policy.hujson`).
- Overlord: this Linux box. Minions: the Windows PC `ngom-ryzen5800x` (LocalSystem) and an LXD container on the
  Linux box. Every Trellis core is its own tsnet node, never the host's Tailscale.
- Test auth key: `~/.config/trellis-e2e/authkey` (reusable, ephemeral, pre-approved, `tag:trellis-pending`).
  Verified: a node joins with that tag and cannot dial the owner's PC.
- Overlord test key: `~/.config/trellis-e2e/authkey-overlord` (reusable, ephemeral, pre-approved,
  `tag:trellis-overlord`) and the overlord-to-overlord grant on tcp 4443 (owner, 2026-11-22). Verified 2026-11-22
  with three ephemeral nodes: overlord to overlord 4443 reached, 4222 blocked; pending to overlord 4443 and 4222
  reached; overlord to pending blocked. Builders never see or use it; only the
  orchestrator's privileged suite does.

## Scenarios (acceptance, suite `e2e006`, privileged, orchestrator-run)
1. **Find by tag.** A minion finds the overlord from the tailnet peer list by `tag:trellis-overlord` (no
   multicast), checks the realm id and realm key against its pin, connects. Works with the minion on Windows and on
   Linux. (E09-S01)
2. **Impostor.** A second node tagged as overlord with another realm key is never used; the minion appends
   `peer_rejected {reason: foreign_realm}` and keeps its link to the real overlord. (E09-S01, E11-S02)
3. **Discovery failure.** With the peer list unavailable, the minion reconnects by its cached overlord (node key,
   realm id, epoch, last address) first. (E09-S02)
4. **Realm once.** The overlord creates realm id, realm key and epoch 1 on first start only; ten restarts keep them;
   changing role needs `trellisd role set` and appends `role_change`. (E11-S01)
5. **Signed and fenced.** Every overlord command carries realm and epoch and is signed; a replayed message from a
   lower epoch or another realm is refused (`peer_rejected {stale_epoch|foreign_realm}`); the minion persists the
   highest epoch it has seen across restarts. Unknown kinds and unsigned messages are refused loudly (event and
   counter), never dropped silently. (E11-S02, E12-S06)
6. **Second overlord.** A second overlord of the same realm starts as standby (no commands); one of a foreign realm
   refuses to start unless `--force-realm` is typed at the console; a clone with a lower epoch demotes itself within
   60 s of the owner running `trellisd realm promote` on the other (spike N S6). Minions that see two signers with
   the same epoch go read-only and the overlord appends `realm_conflict {two_signers}` naming both nodes. (E11-S03,
   E11-S04)
7. **No lost command.** 100 commands acknowledged by the overlord, then the overlord process is killed hard
   (`kill -9`, and once a VM power cut on the LXD side); after restart the minion receives all 100, each exactly once
   by `msg_id` (spike N S8). Request-reply and broadcast both work. (E12-S05)
8. **Minion never listens.** A port scan of the minion's tailnet address finds no open port. (E12-S05)
9. **Offline outbox.** With the overlord down, the minion queues 50 messages, is restarted, and on reconnect the
   overlord receives all 50 in order, no doubles. (E12-S08)
10. **Heartbeat.** The minion core sends a heartbeat every 15 s with versions, restart count and probation state,
    also while aux is stopped; after 3 missed intervals the overlord appends `node_health {unhealthy}`, and
    `{healthy}` when it returns. (E18-S02)
11. **Policy check.** `trellisd doctor` on a minion reports the tailnet policy as matching, and reports the exact
    fix when a minion can reach another minion or a non-overlord port. (E09-S03)

Carried: the sprint-4 and sprint-5 suites (`scripts/ci.sh`, `scripts/e2e004*`, `scripts/e2e005*`) stay green.

## Result (2026-11-22)
`e2e006` was run on the owner's real tailnet from a throwaway LXD container as the overlord side
(`docs/e2e006-linux.txt`): scenarios 1, 2, 3, 4, 5, 6, 7, 9, 10, 11 all pass. Scenario 8 needs the
ordinary-device (no-tag) auth key; the Windows (ryzen) minion half has not been run yet.

## Design decisions
1. **Tailnet access is one interface.** `core/internal/tailnet`: `Start`, `Self`, `Peers()` (with tags and node
   keys), `WhoIs(addr)`, `Dial`, `Listen`; a tsnet implementation and a fake. Every other package uses the
   interface, so all unit tests run without a network. Hostnames: `trellis-overlord-<host>`, `trellis-m-<host>`.
2. **Minion registration in sprint 6 is manual.** The overlord exports a pin file (`trellisd realm export-pin`:
   realm id, realm public key, epoch, overlord node key); the admin installs it on a minion (`trellisd realm pin
   <file>`) and registers the minion on the overlord (`trellisd node add <tailnet-node-key> <node-pubkey>`). Join in
   sprint 7 automates both and keeps these as recovery commands.
3. **NATS authentication by tailnet identity.** The overlord's NATS server listens only on its tsnet listener on
   4222. A custom authenticator resolves the client address with `WhoIs`, requires `tag:trellis-minion` or
   `tag:trellis-pending`, and admits only node keys present and active in the registry. Each node gets subject
   permissions for its own subjects only: publish `trellis.v1.m.<id>.evt.>` and `.req.>`, subscribe
   `trellis.v1.m.<id>.cmd.>`, `trellis.v1.all.>`, `trellis.v1.sys.>` and its own inbox `_INBOX.<id>.>`.
4. **Durable per-minion command streams.** JetStream file store, one stream per minion for O to M commands, write
   sync on every message, duplicate window 2 minutes keyed by the envelope `msg_id`; the minion also keeps a
   received-`msg_id` table (24 h) so a redelivery after the window is still dropped.
5. **One envelope for everything.** Every fleet message is an `envelope.Envelope` sealed with the sender's key:
   realm key for overlord privileged kinds, the minion's node key for minion messages. Kind table (kind, subject,
   direction, origin C or X, payload schema) lives in `schema/v1/fleet/kinds.json` with one payload schema per kind
   for the sprint-6 kinds (`hello`, `heartbeat`, `heartbeat.reply`, `realm.announce`, `node.ping`); unknown kinds,
   unsigned messages, wrong origin and bad schema are refused with `peer_rejected` and a counter.
6. **Outbox is core state.** Minion outgoing messages go through an SQLite outbox in the core state dir; drained in
   order, removed only after the overlord's JetStream ack; survives restart.
7. **Heartbeat is core-only.** Sent by the minion core every 15 s (config `fleet.heartbeat_s`), independent of
   aux; the overlord tracker marks a node unhealthy after 3 missed intervals and appends `node_health` only on a
   state change.
8. **Two overlords.** Overlords probe other `tag:trellis-overlord` peers on start and every 30 s (front door port
   4443, `realm.status`), and listen to `sys.realm` announcements. Same realm, other node holds the lease: standby.
   Foreign realm: refuse unless `--force-realm` at the console (audited `realm_conflict {forced}`). Higher epoch
   seen: demote to standby. `trellisd realm promote` bumps the epoch by one and announces it.
   The overlord-to-overlord grant on tcp 4443 is in place (owner, 2026-11-22).
9. **Core size.** Third-party modules are pinned in `core/internal/deps` (wave 0) and not counted. First-party
   sprint-6 code is expected at about 4,000 to 5,000 lines; the budget was raised to 35,000 by the owner on 2026-11-22
   (plan decision 1; trellisd was 28,616 after T061). Ceiling stays 40,000.
