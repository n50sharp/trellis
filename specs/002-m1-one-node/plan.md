# Plan 002: MVP-M1 sprint 2

- Same stack as plan 001: Go 1.27, `CGO_ENABLED=0`, `golang.org/x/sys` for Linux and Windows APIs. No new
  third-party Go modules except, if spike W1 needs it, a pinned WFP binding (else direct `fwpuclnt.dll` calls).
- New core packages (design 6.3): `core/internal/{supervisor,accounts,sandbox,fence,release,telemetry,stop}`
  and `core/internal/boot` (binary `trellis-boot`). OS-specific files `*_linux.go`, `*_windows.go`.
- Aux: `aux/packages/aux-node` minimal node service (heartbeat loop over `@trellis/aux-sdk`, health, stderr
  logging). It is the thing the supervisor launches, swaps and rolls back; real aux features come later.
- One shared 20-path table `core/internal/accounts/testdata/outside_paths.json` drives the write-denial tests on
  both OSes (Linux paths and Windows paths in one file).

## Test environments (owner decision D1, D2)
- **Linux privileged tests** need root (useradd, setuid launch, cgroups, nftables). This host has no passwordless
  sudo and no VM tool. Proposal: the owner installs LXD once (`sudo snap install lxd && sudo lxd init --auto`);
  the factory then runs privileged suites inside a throwaway Ubuntu 24.04 LXD **system container** (host has no KVM, so no VM; `scripts/priv-linux.sh`), destroyed
  after each run. Nothing privileged runs on this host.
- **Windows privileged tests** need Administrator (local users, ACLs, WFP filters, a service). Options: Ryzen
  (`ngom-ryzen5800x`, already on the tailnet) with every test object prefixed `trellis-test-` and removed after
  each run, or a separate Windows VM/PC. Ryzen ssh currently answers "exec request failed" and needs a check.
- Normal (unprivileged) unit tests keep running in `scripts/ci.sh` as today.

## Waves (cards in a wave run in parallel; next wave starts after the previous one merges)
- **Wave 0, spikes (real hosts):** S1 spike W1: WFP per-user outbound block + Job Object + pipe DACL on
  Windows with Defender on. S2 spike W2: boot shim swaps a running `trellisd.exe` at a fixed path and restores
  LKG with Defender on. S3 spike L1: measure core binary size and RSS against architecture 3.5 targets.
- **Wave 1, foundations:** T011 supervisor and launch records (cross-OS interface, Linux launch). T012 Linux
  accounts (`ctl agent create/list/remove`, 20-path test). T016 release slots, pointer, LKG, probation,
  rollback. T017 `trellis-boot` (Linux systemd notify + watchdog; Windows SCM). T020 CI size ratchet and
  `core-api.json` compatibility test.
- **Wave 2, OS fences:** T013 Windows accounts and launch (LogonUser, CreateProcessAsUser, Job Object, ACL).
  T014 Linux sandbox (bwrap, Landlock fallback) and nftables fence, `doctor` check. T018 `aux-node` minimal
  node service launched as `trellis-svc`, heartbeating.
- **Wave 3, resilience and proof:** T015 Windows WFP fence (from spike W1). T019 flight recorder, `ctl
  status/rollback/quarantine/stop` with aux dead, stop file. T021 end-to-end acceptance suite: the seven
  scenarios of spec 002 scripted, run on the Linux VM and on the Windows host, results attached to the card.

## Builder and review
Factory as in sprint 1: agy builds, Claude takes over on any agy failure (same worktree), reach reviews,
orchestrator merges after `scripts/ci.sh` and, for privileged cards, after the real-host run passes.

## Risks
- Ubuntu 24.04+ AppArmor blocks unprivileged user namespaces, so bwrap may need the Landlock path
  (architecture 3.3). T014 implements both and `doctor` fails loud if neither works.
- WFP per-user filters and Bitdefender/Defender interplay are `[UNVERIFIED]` (architecture 3.4); spike W1 gates T015.
- Core size budget: supervisor plus Windows code is the biggest growth; T020 makes growth visible from wave 1.

## What comes after (sprint 3 preview, not planned in detail)
Egress proxy and vault (E19, X1 spike), broker escalations with grants (E05-S06, S07), agent loop with model
selection, chat and cron (E04, E06), context compiler and capsules (E08-S02..S06), memory and skills (E02, E03).
That completes M1; its exit test is one Linux node and one Windows node each running one agent 7 days with no lost work.
