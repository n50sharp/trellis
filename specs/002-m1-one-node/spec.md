# Spec 002: MVP-M1 "one node", sprint 2: the core runs aux and agents safely

Status: DRAFT for owner review (2026-11-20). Release: MVP, internal milestone M1 "one node" (PRD section 5).
Builds on sprint 1 (spec 001, all ten cards merged, CI green on Linux and Windows).

## Goal in one line
On one Linux machine and one Windows machine, `trellisd` creates an agent's own non-admin account and
private workspace, launches the aux and that agent as their own users, keeps them alive, and swaps or rolls
back the aux by itself, while the agent cannot write outside its workspace or reach the network directly.

## Stories touched
| Story | What this sprint delivers | Not yet (later sprint) |
|---|---|---|
| E05-S01 (part) | `trellisd ctl agent create/list/remove` makes profile record, OS user, home, workspace | Dashboard form, skills/model fields (E17, E06) |
| E05-S02 | Linux agent user (no sudo/adm/docker), uid launch, workspace 0700, 20-path write test | |
| E05-S03 | Windows local user outside Administrators, logon rights denied, workspace ACL agent+SYSTEM, same 20-path test | |
| E05-S05 (Linux) | bwrap or Landlock sandbox, nftables per-user fence, `doctor` names the active mechanism | Egress proxy for allowed requests (E19-S02, sprint 3) |
| E05-S10 | Windows Job Object per agent, WFP per-user outbound block, pipe DACL agent SID only | |
| E15-S03 (part) | Agent user cannot write core binaries/keys (test); CI size ratchet (core <= 15k lines, boot <= 600) | Activation needs approval signature (with E14, M2) |
| E15-S04 | Two aux slots, atomic pointer, last-known-good, probation, rollback within 60 s | |
| E15-S05 | `schema/v1/core-api.json` method table and additive-only compatibility test in CI | |
| E15-S06 (local) | `trellisd ctl status / rollback / quarantine` work with the aux stopped | Same via fleet channel (M2) |
| E15-S07 | Flight recorder: last 10 minutes of core events and aux stderr, readable with aux dead | Dashboard download (E17) |
| E27-S03 | Local stop file and `trellisd ctl stop` work with no aux and no network | Signed fleet stop (M2) |
| K0 boot shim | `trellis-boot` starts the core at a fixed path, keeps `trellisd.lkg`, restores after 3 failed starts | |

## User scenarios (acceptance)
1. As root/Administrator the owner runs `trellisd ctl agent create coder`. The machine gains user
   `trellis-a-coder` (non-admin, no interactive logon), home and workspace owned by it, and a ledger event.
2. `trellisd serve` (under `trellis-boot`) launches `trellis-aux` as `trellis-svc` and `coder`'s agent process
   as `trellis-a-coder`. The core API identifies each caller by peer credentials matched to its launch record.
3. The agent writes inside its workspace freely; each of 20 outside paths fails with a permission error on
   both OSes (the same 20-path table drives both test suites).
4. A direct outbound TCP connection from the agent user fails on both OSes; the core's own connection from
   the same machine succeeds. Loopback to the agent's own port range still works.
5. Killing the aux process makes the core restart it with backoff. Three missed heartbeats or a crash loop
   in a newly activated aux slot flips back to the last-known-good slot within 60 s.
6. With the aux stopped, `trellisd ctl status`, `ctl rollback`, `ctl stop` and the flight recorder all work.
7. Replacing `trellisd` with a build that fails to start three times makes `trellis-boot` restore
   `trellisd.lkg`.

## Success criteria
- `bash scripts/ci.sh` green (Linux tests, Windows vet and cross-build, size ratchet, API compatibility test).
- Privileged tests (users, sandbox, fence, service) pass on a **real** disposable Linux VM and a **real**
  Windows host with Defender on; a cross-build alone does not count (architecture section 14).
- Spikes N S7 / W1 (Windows fence) and W2 (core self-replace at fixed path with Defender on) recorded with a
  result note before their build cards start.

## Out of scope for sprint 2
Agent loop and model calls, egress proxy and vault, broker escalations, memory, skills, dashboard UI, fleet.
These are sprint 3 and later (section "What comes after" in plan.md).
