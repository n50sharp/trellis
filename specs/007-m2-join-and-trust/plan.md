# Plan 007, sprint 7: join, trust, degraded modes, install line (DRAFT for orchestrator and owner review)

Milestone plan: `specs/006-m2-the-fleet/plan.md` (sprints 6 to 10, approved 2026-11-22). Sprint 7 is 59 PRD points.
The code audit (`current-state.md`) finds 14 points already met by M1 and sprint 6 code, so **45 points are left**.
No story is fully done, so none closes on a test alone. Spec: `spec.md`. Tasks: `tasks.md`. Card draft:
`../../scripts/s7_cards_draft.py` (dry-run only). All numbers below come from `s7_cards_draft.py --totals`.

## Shape of the sprint
- Wave 0: the orchestrator lands the shared contracts on main (fleet kinds and payload schemas, the join wire
  schema, one event kind, one guard kind, core API entries, the Cedar join contract, fleetd extension points).
- Wave 1: 7 parallel cards. Four core libraries (registry v2 with the join decision, credentials, policy hard line
  and no-bundle set, object chunking) plus aux guards, release and packaging, and the installers.
  25 points, about 580 core lines.
- Wave 2: 3 parallel cards wiring fleetd, split by role and file: overlord join service, minion join client, and
  orphan mode with object transfer. 16 points, about 580 core lines.
- Wave 3: 2 cards. trellisd commands, API and the broker gate; and the e2e007 suite. 4 points, about 215 core lines.
- Then the orchestrator runs e2e007 on the real tailnet (Linux overlord in LXD, LXD minions on Ubuntu LTS and Debian
  stable, ryzen as the Windows minion).

## Owner decisions (each with the recommended default; the sprint can start on the defaults)
Owner answer 2026-11-22: "Yes to all" for A, C, E and F as put to him. B, D, G, H, I, J, K are taken at their recommended defaults by the orchestrator (B needs the owner to create the reusable non-ephemeral pending key before the first real install; the e2e suite uses the existing ephemeral test key).
**A. Tailnet retag and OAuth client. DECIDED (owner 2026-11-22): default (no retag in sprint 7).** Retagging pending to minion needs an OAuth client with `devices:core` write,
which does not exist. *Recommended:* do not retag in sprint 7. Approval is a Trellis registry state (`active` or
`quarantined`), minions stay `tag:trellis-pending`, and natsx already admits that tag. The grants for pending and
minion are identical, so nothing is lost at the network level. What this costs: at the tailnet level an approved
minion cannot be told from a pending one, and a revoked or quarantined node can still open TCP to 443, 4443 and 4222
(it is refused there by WhoIs, registry and credential checks). To cut one off at the network level, the owner
removes the device in the Tailscale admin console. Revisit in sprint 9, together with B, if per-tag segmentation is
wanted.

**B. Which Tailscale auth key goes into the install line.** Without an OAuth client (`auth_keys` write) the overlord
cannot mint a single-use key per install. *Recommended:* the owner makes one reusable, pre-approved,
**non-ephemeral** `tag:trellis-pending` key with a 90-day expiry. It sits root-only on the overlord
(`/etc/trellis/pending.authkey`, 0600) and `trellisd node invite` embeds it. Every line also carries a single-use,
24 h Trellis invite, so a leaked line joins at most once silently and later joins are quarantined. The installed core
deletes the key file once tsnet is logged in. The ephemeral test key stays for e2e only: ephemeral nodes are removed
when offline, which is wrong for real minions. Accepted risk: the reusable key is on the clipboard of whoever pastes
the line.

**C. Where the install line is served, and how it is trusted. DECIDED (owner 2026-11-22): default (:4443 inside WireGuard, pinned hashes).** *Recommended:* `/get/` on the overlord's existing
tsnet front door **:4443** as plain HTTP inside WireGuard, not :443. Trust comes from the pasted line: it pins the
SHA-256 of `install.sh` or `install.ps1`, and the join argument pins the SHA-256 of `SHA256SUMS`, which pins every
artifact. TLS adds nothing to that chain. :443 with the tailnet TLS certificate comes with the sprint-10 front door
(E17, E30). It needs HTTPS turned on for the tailnet, and the cert puts `trellis-overlord-<host>.taile6e66b.ts.net`
in public Certificate Transparency logs. Limits: the target machine must already reach the tailnet (host Tailscale
as an owner device, or an LXD proxy as in the suite). A machine with no tailnet at all uses `install.sh --from
<dir>` with an offline bundle and the same checks. A public release store is E25 (sprint 9). *Not verified:* whether
HTTPS certs are enabled on the tailnet today.

**D. The "client cert about 24 h" target of E12-S03.** *Recommended:* drop the X.509 client certificate. The channel
is WireGuard plus `WhoIs` on every connect; the realm-signed channel credential (about 1 h, renewed over the
channel, swept on revoke or expiry) covers "a stolen credential expires fast". A TLS client cert would add a CA, a
second renewal loop and core lines for no new protection. The PRD wording is a target; record this as met by an
equivalent.

**E. Artifact signing for E24-S06: real signatures or checksums, and who holds the key. DECIDED (owner 2026-11-22): default (real Ed25519, development key kept on the Linux build box by the orchestrator; key ceremony before the M2 exit test).** *Recommended:* real
Ed25519 signatures in the design 7.1 format now, with a **development release key**. The owner generates it once on
the build box (`~/.config/trellis-release/dev-release.key`, 0600, key id `owner-release-dev-2026`); its public key goes
into `owner-keys.json`, which trellis-boot already loads (`core/cmd/trellis-boot/main.go:19-20`). It is never in a
card or a repo; builders use throwaway keys made inside tests. The real owner root and release key ceremony (design
7.4: offline root, hardware or encrypted release key) happens before the M2 exit test (sprint 10) and before E25
release metadata (sprint 9); the dev key is then removed from the trust store. Checksums alone would leave
trellis-boot's existing signature check (`core/internal/boot/boot.go:147-169`) with nothing to verify.

**F. Core size budget. DECIDED (owner 2026-11-22): first the default (35,000, conditional 36,500); then the owner approved ahead a raise to 40,000 (equal to the ceiling) the same evening.** Headroom is 2,015 lines (32,985 of 35,000; ceiling 40,000). Estimate 1,415 first-party lines,
or 1,760 at the per-card caps. Sprint 6 came out at about 1.8 times its estimate (planned 4,000 to 5,000, measured
about 8,000), which would put sprint 7 near 2,550, over the budget by about 535 lines. *Recommended:* keep 35,000 as
the target. Each card carries a hard cap (estimate plus 25 percent) and stops and reports before passing it. The
owner pre-approves a conditional raise to **36,500** (ceiling unchanged), used only if the size gate fails after
wave 2, so wave 3 does not stall. If the owner prefers no raise, cut in this order: key rotation (E12-S03, about 90
lines, to sprint 8), then core object chunking (E12-S07, about 190 lines) moved to sprint 8 or redone in aux over
`fleet.send`.

**G. Windows boot-time start before the SCM service.** E24-S03 (Windows service, 13 points) is in sprint 9.
*Recommended:* in sprint 7 `install.ps1` registers trellis-boot as a SYSTEM scheduled task at startup with restart
on failure, the same mechanism the e2e harness already uses on ryzen; the SCM service replaces it in sprint 9.

**H. What the install line installs.** *Recommended:* the core (trellisd, trellis-boot), the policy bundle and the
boot service only. Aux needs the Node runtime and the A/B release slots; delivering them to a minion is E25-S01
(sprint 9). A freshly joined minion is a fleet node with no agents until then. The suite stages aux by hand for
scenarios 12 and 13, as e2e005 does.

**I. Default join policy.** *Recommended:* approve a pending- or minion-tagged node with a valid invite (also a
duplicate hostname, which is then flagged); deny a used invite, bad signature, replay, revoked key or rebound
tailnet key; quarantine everything else, until `trellisd node approve`. Alternative: approve any pending-tagged node
with no invite (the literal PRD reading, "identity, tag and policy"); that relies only on the reusable auth key of
B. The rule lives in `policy/default.cedar`, so the owner can change it without code.

**J. "CI" for E24-S02 and E24-S06.** The repo has no hosted CI runner. *Recommended:* accept the orchestrator's LXD
runs (`scripts/ci.sh`, `scripts/release.sh`, the e2e007 image tests on the Ubuntu LTS and Debian stable images) as
CI for this sprint. Revisit when a hosted runner exists.

**K. Hard-line list content.** *Recommended:* the list of spec design decision 13, kept small, forbid-only and
shipped in the binary. The owner may add items; each item is a Cedar forbid rule with a golden case.

## Risks
- **Core lines** (decision F) are the main risk. Wave-2 cards share `core/internal/fleetd`; wave 0 adds extension
  points so their files stay disjoint.
- **First tsnet login time** on a fresh container decides the under-60-s join. Sprint 6 logins took a few seconds,
  but that was never measured end to end from the paste.
- **NATS `DisconnectClientByID`** is used for the first time; the T081 test proves it in-process.
- **Windows execution policy and SmartScreen** may block a downloaded `install.ps1` (not verified on ryzen); the
  pasted line runs it with `-ExecutionPolicy Bypass` for that process only.
- **Breaking change:** `trellisd serve` no longer exits without `--policy`. Tests that expect exit 2 change in T084.

## Carried
- Sprint-4, -5 and -6 suites stay green. e2e006 keeps its manual `node add` path (now also the recovery path).
- Retag, OAuth client, DPAPI node key, SCM service, aux delivery and the dashboard views are deferred as listed in
  the spec's "Not in this sprint".
