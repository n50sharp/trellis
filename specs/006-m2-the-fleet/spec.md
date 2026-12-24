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
- The owner's current tailnet `tail0abc12.ts.net`. Tags `tag:trellis-overlord`, `tag:trellis-minion`,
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
   E11-S04) Clarified 2026-11-22: refusal is a start-time decision. A running overlord that later sees a
   foreign-realm overlord keeps its state and records `realm_conflict {foreign_overlord}` once per realm; otherwise
   any foreign overlord-tagged node would knock the real overlord out, and minions (which skip non-active overlords
   since T072) would lose their link, breaking scenario 2. Found as a load flake of TestImpostorRejectedLinkStaysUp.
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
`e2e006` on the owner's real tailnet, overlord side in a throwaway LXD container, final build
(`-tags ts_omit_peerapiserver`): all 11 scenarios pass (`docs/e2e006-linux.txt`). Fixes found by the real run:
S05 test sealed its replay at the current epoch (T071); S06 minion attached to a stood-down cached overlord and
logged outages as impostors (T072); S08 Tailscale's own peer API port was open on every node (T073); S11 doctor
misread tsnet's refusal wording (beda8e4). Windows half (2026-11-22, `docs/e2e006-windows.txt`): the Windows PC `ngom-ryzen5800x` as a LocalSystem minion
against the Linux overlord: scenarios 1, 2, 3, 4, 5, 7, 8, 9, 10, 11 pass; 6 is overlord-side only (needs two
overlord-tagged nodes) and is covered by the Linux run. The coordinator needs root for the admin endpoint, so it
ran in a throwaway LXD container with a proxy device (`TRELLIS_E2E_COORD_URL`); S08 now re-dials timed-out ports
(64 workers, 3 s) because a remote Windows minion answers a 512-way SYN burst slower than 250 ms.
**Sprint 6 acceptance: met.**
