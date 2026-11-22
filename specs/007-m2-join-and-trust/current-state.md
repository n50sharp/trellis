# Spec 007 input: what the code already does for each sprint-7 story

Checked on main at `bf119f0` (2026-11-22). trellisd is 32,985 first-party lines (Windows count; Linux 30,486;
`bash scripts/core_size.sh`), budget 35,000, so 2,015 lines of headroom. Evidence is `file:line` on that commit.
Status per acceptance criterion: **done**, **partial** or **missing**. "Left" is the PRD points still to earn
(computed by `scripts/s7_cards_draft.py --totals`).

Summary

| Story | PRD pts | Status | Left |
|---|---|---|---|
| E12-S01 join, auto-approve | 8 | missing (identity plumbing exists) | 7 |
| E12-S02 least scope | 3 | missing | 3 |
| E12-S03 short-lived credentials, key rotation | 5 | partial (key storage only) | 4 |
| E12-S04 revoke, reinstall | 5 | partial | 4 |
| E12-S07 large objects | 3 | missing (blob store only) | 3 |
| E24-S01 install line | 5 | missing | 5 |
| E24-S02 Linux packages | 3 | missing (unit file only) | 3 |
| E24-S06 one signed artifact, baked version | 3 | partial (version baked) | 2 |
| E26-S01 orphan mode | 5 | partial (lease sent, outbox) | 4 |
| E26-S02 no-bundle mode | 3 | missing | 3 |
| E26-S03 degraded view, offline control | 2 | partial (offline stop works) | 1 |
| E10-S01 policy on every call and join | 8 | partial (engine, goldens, escalation, egress) | 3 |
| E10-S05 hard line, denial breaker | 3 | partial (forbid rules in bundle) | 2 |
| E10-S06 untrusted tagging, injection scan | 3 | mostly done | 1 |
| **Total** | **59** | | **45** |

No story is fully done. E10-S06 is closest (1 point left).

---

## E12-S01 signed join request, auto-approved (8)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Install line to working channel in under 60 s | missing | Registration is manual: `trellisd node add <tailnet-node-key> <node-pubkey>` (`core/cmd/trellisd/fleet.go:126-129`, `:324-329`) plus `trellisd realm pin <file>` (`fleet.go:188-192`). A minion without a registry row stops with "run trellisd node add on the overlord" (`core/internal/fleetd/minion.go:153-155`). | `POST /v1/join` on the overlord, a join client on the minion, the install line (E24-S01) |
| Outcomes approve, quarantine, deny, each with a logged reason | missing | Registry states are `active` and `revoked` only (`core/internal/registry/registry.go:31-34`, CHECK at `:43`). `audit.Recorder.Join` exists (`core/internal/audit/audit.go:369`) but nothing calls it. No Cedar join action (`policy/schema.cedarschema:30`). | Registry states pending/quarantined, a Cedar `node.join` decision, a `join` event with reason |
| Identity read from the Tailscale daemon, never a client header | partial | The pattern exists: `WhoIs` on the connection for `GET /v1/node` (`core/internal/fleetd/overlord.go:240-251`) and for NATS admission (`core/internal/natsx/auth.go:81-94`, tag check `:85-94`). There is no join endpoint yet. | Join handler takes node key, host and tags from `WhoIs` only |

## E12-S02 a new minion gets only view and pause/kill scopes (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Wider scopes need a separate approval (policy or human) | missing | No scopes column (`registry.go:36-46`). The kind table has 5 kinds and no `scope.set`, `node.pause` or `node.kill` (`schema/v1/fleet/kinds.json`). `fleetd.checkSend` checks only origin, not scope (`core/internal/fleetd/ops.go:108-124`). | Scopes column with default `[view, pause_kill]`; a scope per kind; the overlord and the minion refuse kinds outside the scope; widen only from the overlord console, with `scope_change` |
| Effective scope shown per minion in the dashboard | missing | No dashboard until E17 (sprint 10). `fleet.status` nodes carry no scopes (`ops.go:19-35`). | Scopes in `fleet.status`, `node.list` and `trellisd node list` now; the dashboard shows them in sprint 10 |

## E12-S03 short-lived credentials and key rotation (5)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Channel credential about 1 h, client cert about 24 h, renewed before expiry | missing | NATS admission is `WhoIs` + tag + registry on each connect, with no credential (`natsx/auth.go:61-107`). A token, if one is presented, must be the internal overlord token (`auth.go:70-76`). No `cred.renew` kind. | A realm-signed 1 h channel credential, presented at NATS connect and renewed over the channel. The X.509 cert is an owner decision (plan D). |
| Minion key rotated every 90 days; new key signed by old | missing | `fleetd/node.key` is created once and never rotated (`core/internal/fleetd/fleetd.go:293-326`). The envelope already accepts several keys per sender (`core/internal/envelope/envelope.go:300-310`), which a grace window can use. | `key.rotate` request signed by the old key with proof from the new key, registry update, `key_rotated` event |
| Credentials stored where only the privileged helper can read them | partial | `node.key` is 0600 in a 0700 `fleetd/` dir (`fleetd.go:296`, `:311`) under the core state dir, which is root-only on Linux (`core/internal/vault/vault_unix.go:20-23`) and SYSTEM+Administrators with a protected DACL on Windows (`vault_windows.go:20-21`). It is protected by inheritance but not tested. The architecture asks for DPAPI on Windows (`docs/spec/03-architecture.md:761`); that is not done. | Privileged check that an agent user cannot read `node.key` or `cred.json`. DPAPI stays deferred (noted). |

## E12-S04 revoke within 60 s; a reinstall cannot reclaim the id (5)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Revoked minion disconnected within 60 s | partial | `trellisd node revoke` flips the row in `registry.db` directly, with no running-core path, no ledger event and no kick (`fleet.go:330-335`, `registry.go:185-188`). NATS refuses an inactive node only on its next connect (`auth.go:99-101`). The overlord drops the sender key at the next `syncNodes` (`overlord.go:174-195`), which runs every 30 s (`fleetd.go:145-147`), so later messages are refused, but the live NATS connection and the minion's subscriptions stay open. No `node.revoke` API (`core/internal/api/api.go:113-169`) and no `sys.revoke` kind. | `node.revoke` on the running core: registry row, `revoke` event, immediate sync, close the client connection, signed `sys.revoke`, minion stops |
| Reinstall with a new key appears as a new minion flagged as duplicate hostname | partial | A new tailnet node key gets a new `node_id` (`registry.go:101-108`, `:110-137`, UNIQUE `tailnet_node_key` at `:39`). There is no duplicate-hostname flag. | `duplicate_of` set when the `WhoIs` host matches an existing row |

## E12-S07 large files over the channel with SHA-256 checks (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Up to 64 MB per object, in chunks | missing | No object or chunk kind (`schema/v1/fleet/kinds.json`). `blob.get` over JSON-RPC is capped at 8 MiB (`core/internal/api/blob.go:19-20`, `:65-68`; `docs/spec/05-design.md:88`). | Chunked transfer over the signed link; `blob.get` gets offset and length so aux can read more than 8 MiB |
| Receiver rejects any object whose hash does not match | missing (building blocks) | The blob store is SHA-256 content-addressed (`core/internal/blob/blob.go:31-52`). The envelope has an artifact hash check (`envelope.go:102`). Nothing uses either on the channel. | Receiver checks the whole object against the signed manifest, rejects loudly and stores nothing |

## E24-S01 one pasted install line served by the overlord (5)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Installs, configures from one argument, joins and starts | missing | No `install.sh` or `install.ps1`. The overlord front door serves only `/v1/realm` and `/v1/node` (`overlord.go:235-263`). The only packaging file is `packaging/linux/trellis-boot.service`. | `/get/` on the overlord, `trellisd node invite` printing the line, Linux and Windows installers |
| Checksums verified before anything runs; the same script uninstalls | missing | none | SHA-256 of the script pinned in the line, `SHA256SUMS` hash in the argument, `--uninstall` |

## E24-S02 Linux packages with boot-time services (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Fresh Ubuntu LTS and Debian stable install end to end in CI | missing | The systemd unit exists (`packaging/linux/trellis-boot.service`). No package build, no install test. The repo has no hosted CI; "CI" is `scripts/ci.sh` run by builders and the orchestrator. | `.deb` build script; LXD install test on the Ubuntu LTS and Debian stable images (orchestrator-run) |

## E24-S06 one signed artifact per OS, version baked in (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| No git or network call at startup to learn the version (test) | partial | The version is injected by `-ldflags -X` (`core/internal/version/version.go:1-8`; `scripts/ci.sh:23-25`, `:40`), printed by `trellisd version` (`core/cmd/trellisd/main.go:78-84`) and checked in `ci.sh:50-56` and `main_test.go:23`. No test proves that startup runs no git or network call. | Test: `trellisd version` and `serve` start with an empty `PATH` and no network, and report the baked version |
| (story text) one signed artifact per OS, built once in CI | partial | `ci.sh` cross-builds linux/amd64, linux/arm64 and windows/amd64 into `bin/` on every run (`ci.sh:27-41`) as a gate, not a release. No `SHA256SUMS`, no signatures, no release script. The verify side exists: `envelope.SignArtifact` and `VerifyArtifact` (`envelope.go:628`, `:682`), and `trellis-boot` checks `trellisd.next.sig.json` against the owner keys (`core/internal/boot/boot.go:147-169`). | `scripts/release.sh` builds once and writes `SHA256SUMS` and `<artifact>.sig.json` (design 7.1); signing key custody is plan decision E |

## E26-S01 orphan mode after 2 lease periods (5)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Enter orphan mode after 2 lease periods without a valid lease | missing | The overlord puts a realm-signed lease into `heartbeat.reply` with `Until = now + 3 x interval` (45 s) (`core/internal/fleetd/heartbeat.go:73-80`). Architecture 8.6 says ttl 90 s (`03-architecture.md:700`). The minion stores the lease (`fleetd/heartbeat.go:45`, field `fleetd.go:100`) and nothing reads it. `fleet.status` has no `lease_expires` or `orphan` (`ops.go:19-35` against `05-design.md:73`). | Lease watchdog, `degraded`/`recovered` events (recorder helpers exist: `audit.go:409-418`), status fields |
| Pending escalations wait; none run | missing | The broker decides and runs with no degraded gate (`core/internal/broker/service.go:252-290`). | Gate: while orphaned, escalations stay pending and none run |
| (story text) keep last verified policy, queue events | done | The policy is loaded once at start (`main.go:438-447`) and no fleet policy push exists yet; the minion outbox queues and drains in order (E12-S08, sprint 6, `core/internal/fleet/outbox.go:50-106`). | Covered by the scenario only |

## E26-S02 no policy bundle: workspace only, no network, no escalation (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Test with no bundle: network and escalation attempts denied | missing | `trellisd serve` refuses to start without `--policy` or with a broken bundle (`main.go:433-447`). An engine with no bundle returns `ask`, not forbid (`core/internal/policy/policy.go:264-271`). `policy.status` can report `source: none` (`api.go:1385-1395`), but serve never reaches that state. | A built-in no-bundle Cedar set; serve falls back to it, reports `source: none` and appends `degraded {what: policy}` |

## E26-S03 degraded state shown; local CLI works offline (2)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Banner names what is degraded and since when | missing | No dashboard yet (E17, sprint 10). `trellisd ctl status` prints release, stop, agents and ledger head only (`core/cmd/trellisd/ctl_ops.go:47-120`). `degraded` events are never written (`audit.go:409` has no caller). | Banner in `trellisd ctl status` and `trellis status`; dashboard banner with E17 |
| Local pause and kill work offline | done (untested offline) | `trellisd ctl stop [--kill-inflight]` writes the local stop file and needs no overlord (`ctl_ops.go:197-238`); serve watches it (`main.go:491-517`); `proc.signal` is admin-local (`api.go:139`). | e2e check with the overlord down |

## E10-S01 deterministic policy check on every tool call, escalation, network request and join (8)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| No matching rule means ask, never silent allow | done | `policy.go:301-314` (no reason, so `Ask`); a forbid that errors fails closed (`:303-305`). | none |
| 20 golden cases separate permit, forbid and ask | done | 51 cases in `policy/golden/*.json`; `TestGoldenCases` requires at least 20 and all three outcomes (`core/internal/policy/policy_test.go:42-100`). | Add join cases (wave 0) |
| Decision time p99 at or below 5 ms on a minion | missing (not measured) | No latency test or benchmark in core. | p99 test (10,000 decisions) in `go test`, plus a measurement on both minions in e2e007 |
| (story text) on every tool call, escalation, network request and join | partial | Escalation: `broker/service.go:252-257`. Network: `core/internal/egress/egress.go:153-167`. Tool calls: not checked; `Registry.runTool` runs after the loop guard and schema check only (`aux/packages/tools/src/registry.ts:199-230`; `ToolCore` has no policy method, `:29-31`). Join: no `Node` principal (`policy.go:423-433`) and no join action (`policy/schema.cedarschema:30`). | Tool-call gate in aux (calls `policy.decide`); `node.join` action |

## E10-S05 hard-line list and denial circuit breaker (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Hard-line actions blocked even if a rule permits them | partial | The default bundle forbids sensitive paths and risk 5 (`policy/default.cedar:85-87`, `:155-157`), and these beat a permit in the same bundle. But they live in the replaceable bundle, there is no hard-line list before Cedar (architecture K4; design `hardline.toml`, `05-design.md:486`), and `E_HARDLINE` is defined (`core/internal/errs/errs.go:15`, `:114`) but never returned. | Embedded hard-line set evaluated before the bundle, returning `E_HARDLINE` |
| After 3 denials in a row the agent is told to stop and ask | missing | `denial_breaker` is a `guard_notice` kind (`schema/v1/events.json:1913`) but is used only for "service unavailable" notices (`aux/packages/agent-runtime/src/loop.ts:1272`, `aux/packages/memory/src/config.ts:180`, `embed.ts:366`). The only breaker is the identical-call loop guard (`aux/packages/tools/src/guard.ts:1-4`). | Consecutive-denial counter in agent-runtime; move the misused notices to a new `unavailable` guard kind |

## E10-S06 untrusted tagging and injection scan (3)
| Criterion | Status | Evidence | Left to do |
|---|---|---|---|
| Untrusted content is tagged in the model's input | partial | Web and recall/history tools are fenced (`aux/packages/agent-runtime/src/untrusted.ts:7-14`, `:84-86`), and so is automatic retrieval (`aux/packages/context/src/view.ts:290`). Not covered: shell/process output and content from other agents (fleet deliveries). | Fence shell/process output and fleet-sourced text; source-matrix test |
| Scan rejects the test set of known injection patterns in memory and skill writes | done | `aux/packages/skills/src/scan.ts` with 53 refuse and 45 allow cases (`src/testdata/injection-cases.json`, test `scan.test.ts:21`), used by `skills.ts:150`, `notes.ts:116` and memory `remember.ts:142` (test `remember.test.ts:56`). | none |
| No approval granted on the basis of untrusted text alone | done | Broker refuses untrusted-only provenance (`core/internal/broker/service.go:176-187`, `:240-241`); e2e005 scenario. | none |

---

## Reusable pieces found (cuts core lines)
- `audit.Recorder` already writes `join`, `revoke`, `scope_change`, `degraded` and `recovered` (`audit.go:369-418`), and the event kinds exist (`core/internal/events/events.go:28-30`, `:52-53`).
- `E_DEGRADED` and `E_HARDLINE` exist (`errs.go:15`, `:26`, `:180`). The only new contract kind is `key_rotated`.
- `natsx` already admits `tag:trellis-pending` (`auth.go:13-16`, `:85-94`), so keeping minions pending at the tailnet level needs no change.
- `tailnet.TSNetNode.ListenTLS` exists (`core/internal/tailnet/tsnet.go:248-253`) if :443 with tailnet TLS is chosen later.
- `envelope.SignArtifact` and `VerifyArtifact` cover design 7.1 (`envelope.go:628-700`); only a signing tool is missing.

## Not verified
- Whether HTTPS certificates are enabled on the tailnet (needed only if the install line moves to :443).
- Which LXD images are present (`ubuntu:26.04` or `24.04`, `images:debian/13`).
- p99 policy latency on the minions (never measured).
- Whether Windows Defender or SmartScreen blocks an unsigned `install.ps1` run from the pasted line on ryzen.
