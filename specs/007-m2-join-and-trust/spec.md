# Spec 007, sprint 7: a minion joins with one pasted line, gets least trust, and stays safe when cut off

Milestone: MVP-M2, the fleet (plan: `specs/006-m2-the-fleet/plan.md`). Sprint 7 of 5 in M2. 59 PRD points, of which
45 are left after the code audit (`current-state.md`). Owner decisions for this sprint: `plan.md`.
Stories: E12-S01, E12-S02, E12-S03, E12-S04, E12-S07; E24-S01, E24-S02, E24-S06; E26-S01, E26-S02, E26-S03;
E10-S01, E10-S05, E10-S06.
Builds on: sprint 6 (spec 006, accepted 2026-11-22): realm, registry, tailnet, natsx, fleet link, heartbeat with a
lease in `heartbeat.reply`, manual `trellisd node add` and `realm pin`.

## Outcome
The owner runs `trellisd node invite` on the overlord and pastes the printed line on a fresh Linux or Windows
machine. The installer checks every checksum before it runs anything, installs, configures from that one argument,
starts the core, and the minion joins by itself in under 60 s: a signed join request, identity from Tailscale
`WhoIs`, and a deterministic Cedar decision (approve, quarantine or deny, each with a logged reason). A new minion
gets only the `view` and `pause_kill` scopes, a realm-signed channel credential that lives about one hour and is
renewed over the channel, and a node key that rotates every 90 days. Revoking a minion cuts it off within 60 s; a
reinstall shows up as a new minion flagged as a duplicate hostname. Files up to 64 MB move over the channel in
checked chunks. A minion that loses its overlord lease goes into orphan mode (work goes on in the workspace, nothing
escalates), and a minion with no policy bundle allows workspace actions only. Every tool call, escalation, network
request and join gets a policy decision; a hard-line list beats any rule; three denials in a row stop the agent.
Release builds happen once per OS, carry a baked-in version and signatures, and Linux gets a `.deb` with a boot
service.

Not in this sprint: retagging `tag:trellis-pending` to `tag:trellis-minion` (plan decision A: approval is a Trellis
registry state); per-install single-use Tailscale auth keys (needs an OAuth client); X.509 client certificates (plan
decision D); the Windows SCM service (E24-S03, sprint 9; sprint 7 uses a SYSTEM boot task); aux bundle delivery to a
new minion (E25-S01, sprint 9; the install line installs the core and the policy bundle); the dashboard banner and
the per-minion scope view (E17, sprint 10; sprint 7 shows both in the CLI and `fleet.status`); fleet policy publish
(E10-S03, sprint 8); DPAPI for the node key on Windows (the state-dir DACL protects it, as today).

## Environment (owner decisions 2026-11-22 and plan.md)
- Tailnet `tail0abc12.ts.net`, unchanged from sprint 6. Tags `tag:trellis-overlord`, `tag:trellis-minion` and
  `tag:trellis-pending`. Grants: owner devices reach everything; pending and minion nodes reach only the overlord on
  tcp 443, 4443 and 4222; overlord to overlord on tcp 4443. No OAuth client, so nothing is retagged. Minions stay
  `tag:trellis-pending` at the tailnet level; natsx already admits both tags.
- Overlord: the Linux box. For the privileged suite the overlord core runs in a throwaway LXD container as root,
  as in e2e006 (`TRELLIS_E2E_COORD_URL`).
- Linux minions: fresh LXD containers made from the current Ubuntu LTS image (`ubuntu:26.04`, or `ubuntu:24.04` when
  the remote lacks it) and the Debian stable image (`images:debian/13`). A container has no Tailscale of its own
  before install, so it reaches the overlord's `:4443` `/get/` through an LXD proxy device on the host; the host's
  own Tailscale is an owner device.
- Windows minion: the PC `ngom-ryzen5800x` (ssh alias `ryzen`), with the PowerShell line run as Administrator; its
  host Tailscale is an owner device and reaches `:4443` directly. trellis-boot runs as LocalSystem from a boot
  scheduled task.
- Keys, read by path only and never printed: `~/.config/trellis-e2e/authkey` (pending, reusable, ephemeral,
  pre-approved; the test install lines carry it) and `~/.config/trellis-e2e/authkey-overlord`. For real minions the
  owner makes one reusable, pre-approved, non-ephemeral pending key (plan decision B). The release signing key for
  the suite is the development release key of plan decision E (`TRELLIS_RELEASE_KEY_FILE`). Builders never see any
  of these keys.
- "CI" for E24-S02 and E24-S06 means the orchestrator's runs of `scripts/ci.sh`, `scripts/release.sh` and the LXD
  image tests (plan decision J). The repo has no hosted CI.

## Scenarios (acceptance, suite `e2e007`, privileged, orchestrator-run)
1. **Install line, Linux.** `trellisd node invite --os linux` on the overlord prints one line. Pasted as root into a
   fresh container of each image (Ubuntu LTS and Debian stable), the line downloads `install.sh` from the overlord's
   `:4443/get/` and checks its SHA-256 before running it. The script checks `SHA256SUMS` against the hash in the
   argument and every artifact against `SHA256SUMS`, installs the `.deb` (systemd unit enabled at boot), pins the
   realm and starts the core. Within 60 s of the paste: the registry row is `active`, the overlord ledger has
   `join {outcome: approve, reason}`, the link is up, the first `hello` has arrived, and the tailnet auth key file is
   gone from the minion. Rebooting the container brings the core back with no action. `install.sh --uninstall`
   removes the service and binaries and keeps the state; `--purge` removes the state too. (E24-S01, E12-S01, E24-S02)
2. **Install line, Windows.** The same on ryzen with the PowerShell line run as Administrator: checksums first,
   install, a SYSTEM boot task, join in under 60 s, `-Uninstall` cleans up. (E24-S01, E12-S01)
3. **Join outcomes and identity.** A join with a valid invite is approved. A join with no invite or an expired one is
   quarantined with a reason, gets no credential, cannot connect to NATS, and becomes active only after
   `trellisd node approve <id>` at the overlord console. A join with an already-used invite, a bad signature, a
   replayed nonce, a revoked node key, or a tailnet node key bound to another node key is denied (403) with a
   reason. Each decision is one `join` event with its reason and the Cedar policy ids. A forged hostname in the
   request body changes nothing: the host and node key come from `WhoIs`. (E12-S01, E10-S01)
4. **Least scope.** A new minion has scopes `[view, pause_kill]`, shown in `trellisd node list`, `node.list` and
   `fleet.status`. `node.pause` and `node.kill` from the overlord reach its local stop. Sending it an object (scope
   `work`) is refused with `E_FORBIDDEN` until `trellisd node scope <id> add work` at the overlord console, which
   appends `scope_change` and sends a signed `scope.set`. The minion also refuses a command kind outside its scopes
   (`peer_rejected {out_of_scope}`). (E12-S02)
5. **Short-lived credential.** With `cred_ttl_s = 120` on the overlord, the minion renews its channel credential over
   the channel before expiry: at least two renewals in five minutes, and the link never drops. A credential copied
   to another tailnet node is refused at NATS connect (the `WhoIs` node key does not match). An expired credential
   on a live connection is closed by the sweep within 60 s. An agent OS user can read neither `fleetd/node.key` nor
   `fleetd/cred.json` (Linux: open fails with EACCES; Windows: access denied for a standard user). (E12-S03)
6. **Key rotation.** `trellisd node rotate-key` on the minion (the same path runs on its own when the key is older
   than `key_rotate_days`, default 90) sends a request signed by the old key with proof from the new key. The
   overlord updates the registry and appends `key_rotated`. Messages sealed with the old key are accepted for the
   10-minute grace window and refused after it. (E12-S03)
7. **Revoke and reinstall.** `trellisd node revoke <id>` on the running overlord appends `revoke`, closes the minion's
   NATS connection and publishes a signed `sys.revoke`. Within 60 s the minion reports `revoked` and stops
   reconnecting, and any connect attempt is refused. Wiping the machine's state and pasting a new install line
   gives a new node id flagged `duplicate_of` the old one; the old row stays revoked. (E12-S04)
8. **Large object.** With scope `work` granted, a 64 MiB blob goes from the overlord to the Windows minion and back
   in 128 KiB chunks and arrives with the same SHA-256. Killing the overlord mid-transfer delays the transfer but
   does not break it: it completes after restart, with every chunk applied once. An `obj.done` with the wrong hash,
   sent from the admin console, is rejected with `peer_rejected {bad_hash}` and nothing is stored. (E12-S07)
9. **Orphan mode.** With `lease_s = 10`, the overlord is stopped. After 20 s the minion is orphaned: one `degraded
   {what: lease}` event, and `fleet.status` shows `orphan: true` and `lease_expires`. While orphaned, a permitted
   workspace tool call still runs, a new escalation stays pending and does not run, and `fleet.send` messages queue
   in the outbox. With the overlord back: one `recovered` event, the outbox drains in order, and the pending
   escalation goes on. (E26-S01)
10. **No policy bundle.** A minion core started without `--policy` (and once with a broken bundle) starts anyway:
    `policy.status` says `source: none` and `degraded {what: policy}` is appended. An agent's workspace file write is
    permitted; `net.request` and `escalate` are forbidden. (E26-S02)
11. **Degraded view, offline control.** While scenarios 9 and 10 hold, `trellisd ctl status` and `trellis status`
    print a first line `DEGRADED: <what> since <time>`. With the overlord down, `trellisd ctl stop`, `ctl stop
    --kill-inflight` and `proc.signal pause` all take effect within 5 s. (E26-S03)
12. **Policy on every tool call, hard line, breaker.** On each minion, with the scripted fake model: a tool call
    outside the workspace gets `ask` and the agent is told to escalate. A hard-line action (shell `mkfs` on a disk
    device, deleting the core state dir, stopping the trellis-boot service) gets `E_HARDLINE`, even under a test
    bundle with a broad permit. After three denials in a row the agent receives the stop-and-ask text, the turn ends,
    and `guard_notice {denial_breaker}` is in the ledger. p99 of 10,000 decisions is at most 5 ms on the LXD minion
    and on ryzen. (E10-S01, E10-S05)
13. **Untrusted content.** Shell output and a fleet-delivered message reach the model inside the untrusted fence. A
    memory write carrying an injection pattern from the test set is refused. An escalation whose only provenance is
    untrusted is refused (carried from e2e005). (E10-S06)
14. **Artifacts and version.** `scripts/release.sh` builds each target once. Every binary and `SHA256SUMS` has a
    `sig.json` (design 7.1) that verifies with the development release key, and trellis-boot accepts a signed core
    swap. Started with an empty `PATH` and no route to the internet, `trellisd version` and the minion heartbeat
    report the baked version. (E24-S06, E24-S02)

Carried: the sprint-4, sprint-5 and sprint-6 suites (`scripts/ci.sh`, `scripts/e2e004*`, `scripts/e2e005*`,
`scripts/e2e006*`) stay green. e2e006 keeps using the manual `node add` and `realm pin` path, which stays as the
recovery path (design decision 2).

## Design decisions
1. **Approval is registry state, not a tailnet tag.** Registry states `pending`, `active`, `quarantined` and
   `revoked`. NATS admission needs `active` plus a valid credential. The tailnet tag stays `tag:trellis-pending`
   (plan decision A); `tag:trellis-minion` is accepted too, for a later retag.
2. **Join protocol.** `POST /v1/join` on the overlord's tsnet `:4443`. The body follows `schema/v1/fleet/join.json`
   (`v, node_pub, hostname, os, arch, versions, nonce, ts, invite`) and is signed by the node key over its JCS
   form. The overlord takes node key, host and tags from `WhoIs` on the connection, never from the body. Checks, in
   order: signature, timestamp within 60 s, nonce unseen in 10 minutes, tag, tailnet key not bound to another node
   key, node key not revoked. Then Cedar: principal `node:<host>`, action `node.join`, resource attributes `tag`,
   `invite` (`valid|none|expired|used|unknown`) and `duplicate_host`. **permit = approve, forbid = deny, ask (no
   rule) = quarantine.** Default rules (wave 0): permit a pending or minion tag with a valid invite; forbid a used
   invite; everything else falls to ask. Every outcome is a `join` event with reason and policy ids
   (`audit.Recorder.Join`). The same node key re-joining with the same tailnet key is idempotent: it gets the existing
   row and a fresh credential, with no new event. That is also how a manually added node (`trellisd node add`) and a
   minion whose credential expired while it was offline get a credential.
3. **Invite.** `trellisd node invite` mints a single-use invite (32 random bytes, stored as its SHA-256, 24 h) and
   prints the line. The tailnet auth key in the line is the owner's reusable pending key, kept root-only on the
   overlord (plan decision B). A leaked line can therefore join at most once silently; a second join is
   quarantined.
4. **Where the line comes from.** `/get/` is served on the existing tsnet `:4443` (plain HTTP inside WireGuard).
   Trust comes from the pasted line: it pins the SHA-256 of `install.sh` or `install.ps1`, and the join argument
   pins the SHA-256 of `SHA256SUMS`, which lists every artifact. TLS on `:443` comes with the sprint-10 front door
   (plan decision C). `--from <dir>` installs an offline bundle with the same checks.
5. **Join argument.** `t7.<base64url(JSON)>` with `v, get_url, overlord_host, overlord_node_key, realm_id, realm_pub,
   epoch, sums_sha256, invite, authkey, os`. The installer writes the pin file and runs the existing `trellisd realm
   pin`, so the sprint-6 manual path stays the recovery path. It writes `[fleet]` config, `<state>/fleetd/authkey`
   and `<state>/fleetd/invite` (0600, root or SYSTEM). The core deletes the auth key file once tsnet is logged in,
   and the invite once a decision is made.
6. **Scopes.** Registry column `scopes`, default `["view", "pause_kill"]`. Each fleet kind has a `scope` in
   `kinds.json` (wave 0): `node.ping` is view; `node.pause` and `node.kill` are pause_kill; `obj.chunk` and `obj.done`
   are none (they deliver an object TO the node, so a view-only minion must still receive them; corrected 2026-11-22
   when the two parallel cards met), and the overlord refuses `obj.up.*` from a minion without `work`; core system
   kinds (heartbeat, realm, cred, revoke) have none. The overlord refuses to send a kind
   outside the node's scopes (`E_FORBIDDEN`), the admin console included. The minion refuses it too (defence in
   depth). Only `trellisd node scope` at the overlord console widens scopes (a human act); it appends
   `scope_change` and sends `scope.set`.
7. **One credential, about one hour.** A realm-signed channel credential `{node_id, tailnet_key, node_pub, scopes,
   realm, epoch, issued_at, expires}`, presented as the NATS connect token. The authenticator checks the signature,
   the expiry, that the `WhoIs` node key matches, and that the registry row is active. The minion renews at half
   life with `cred.renew`. Every 15 s the overlord sweeps live connections and closes those of revoked nodes or
   expired credentials. No X.509 client certificate (plan decision D). `cred.json` sits next to `node.key` in
   `<state>/fleetd`, root-only or SYSTEM-only by the state dir.
8. **Key rotation.** After `key_rotate_days` (default 90), or on `trellisd node rotate-key`, the minion swaps keys
   atomically (`node.key.new`, then a rename, with rollback) and sends `key.rotate`, sealed by the old key and
   proven by the new one. The overlord records the new key, keeps the old one valid for 10 minutes, and appends
   `key_rotated`, the one new event kind of this sprint.
9. **Revoke.** `node.revoke` (admin API) and `trellisd node revoke` act on the running core: registry `revoked`, a
   `revoke` event, an immediate sender-key sync, `DisconnectClientByID` for the node's NATS clients, and a
   realm-signed `sys.revoke`. The named minion closes its link, writes `fleetd/revoked` and never reconnects. A
   reinstall has a new state, so it gets a new node key and node id; a row whose `WhoIs` host matches an existing
   row gets `duplicate_of`.
10. **Large objects through the core, over the existing signed link.** `fleet.send_object {to, ref}` (aux or admin).
    The core splits the blob into `obj.chunk` messages (128 KiB raw, base64) and ends with `obj.done {ref, size,
    chunks, chunk_size}`. Overlord to minion uses the durable command stream; minion to overlord goes through the
    outbox as `obj.up.chunk` and `obj.up.done` (same payloads; one kind per direction because a kind has one
    subject). So the transfer survives restarts and every message is sealed. The receiving core stages into
    `<state>/objects/<hex>.part`, checks the SHA-256 of the whole object, commits it to the blob store and delivers
    `obj.ready {ref, from, size}` to `fleet.subscribe`. A mismatch gives `peer_rejected {bad_hash}` and stores
    nothing. Maximum 64 MiB (`max_object_mb`). `blob.get` gets `offset` and `length` so aux can read objects larger
    than the 8 MiB per-call cap.
11. **Lease and orphan mode.** The lease in `heartbeat.reply` lasts `lease_s` (default 90 s, architecture 8.6).
    Sprint 6 used 3 heartbeats. A minion with no valid lease (its pin's realm and epoch, not yet expired) for
    2 x `lease_s` is orphaned: `degraded {what: lease, since}`; then `recovered` when a valid lease comes back.
    While orphaned, the policy in force stays, the outbox queues, and workspace work continues. The broker stores
    new escalations as pending with reason `orphan` and runs none, not even permitted ones, until the lease
    returns. `fleet.status` gains `lease_expires`, `orphan` and `degraded[] {what, since, detail}`. New `[fleet]`
    keys: `get_dir, lease_s, cred_ttl_s, key_rotate_days, max_object_mb, require_cred`.
12. **No bundle is a safe mode, not a crash.** `trellisd serve` starts with a built-in Cedar set (embedded in the
    binary) when `--policy` is absent or the bundle does not load. The set permits agent file and exec actions inside
    the workspace at risk 1 to 3 and forbids `net.request`, `secret.use`, `secret.read` and `os.escalate`.
    `policy.status` reports `source: none` and `degraded {what: policy}` is appended.
13. **Hard line before Cedar.** An embedded `hardline.cedar` (forbid rules only, ids `hl-*`) is checked first. A match
    is `forbid` with `hardline: true` and maps to `E_HARDLINE`; the bundle is not consulted. It ships inside the
    signed binary, so no bundle publish can drop it. The list covers disk wipes (mkfs, wipefs, dd to a device,
    diskpart, format, `rm -rf /`) and disabling the harness (writes or deletes under the core state, bin and release
    dirs; stopping, disabling or deleting the trellis-boot service or task; killing trellisd).
14. **Tool-call policy and the breaker live in aux; the OS sandbox stays the hard boundary.** Before running a tool,
    the tool registry asks the core's `policy.decide` (file tools as `fs.*`, shell and process as `exec.run` with
    `argv`, `web_fetch` as `net.request`). The core records the decision as it already does. agent-runtime counts
    consecutive `forbid`, `ask`, hard-line and denied escalations; on the third it tells the agent to stop and ask,
    ends the turn and appends `guard_notice {denial_breaker}`. The current misuse of `denial_breaker` for "service
    unavailable" moves to a new guard kind `unavailable` (wave 0). Shell and process output and fleet-delivered text
    join the untrusted fence.
15. **Packaging.** Linux: a `.deb` built by `packaging/linux/build-deb.sh` (dpkg-deb) with the existing systemd unit;
    postinst enables it and starts it once `/etc/trellis/core.toml` exists. Windows: `install.ps1` registers a
    SYSTEM scheduled task at boot until the SCM service of E24-S03 (plan decision G). The line installs the core
    and the policy bundle only (plan decision H).
16. **One build per OS, signed.** `scripts/release.sh` builds each target once with the version baked in through
    `-ldflags` (no git or network call at startup; a test runs `trellisd version` with an empty `PATH`). It writes
    `SHA256SUMS` and a `<file>.sig.json` per binary and for `SHA256SUMS` (design 7.1), signed by
    `aux/scripts/sign-artifact.mts` (Node, no dependency) with the development release key (plan decision E). A Go
    test checks that `envelope.VerifyArtifact` accepts its output.
17. **Core size.** Only the join service, credentials, revoke, scopes, orphan, object chunking, hard line and
    no-bundle code go into trellisd; installers, packaging, signing, the tool gate, the breaker and the CLI banner
    are scripts or aux. Estimate 1,415 first-party lines (per-card caps 1,760) against 2,015 lines of headroom under
    the 35,000 budget. At sprint 6's overrun (about 1.8 times the estimate) it would be about 2,550, which does not
    fit; see plan decision F. Each card states its cap and stops and reports before passing it.

## Result
Not run yet.
