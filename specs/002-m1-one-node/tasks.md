# Tasks 002 (each task = one factory card; builder agy, fallback Claude)

Wave 0 (spikes, real hosts, result note in `docs/spikes/`)
- [ ] S1 Spike W1 / N S7: Windows WFP per-user outbound block, Job Object caps, pipe DACL agent SID only, with Defender on
- [ ] S2 Spike W2: `trellis-boot` replaces a running `trellisd.exe` at a fixed path and restores LKG, Defender on
- [ ] S3 Spike L1: core binary size and RSS vs architecture 3.5 targets (Linux and Windows)

Wave 1
- [ ] T011 `core/internal/supervisor`: Launcher interface, launch records, Linux fork/exec as uid/gid with fixed env and cgroup caps, heartbeat watch, restart with backoff (K1, design 6.3)
- [ ] T012 [P] `core/internal/accounts` Linux: `trellisd ctl agent create/list/remove`, user `trellis-a-<agent>`, home and workspace 0700, shared 20-path denial test (E05-S01 part, E05-S02)
- [ ] T016 [P] `core/internal/release`: aux slots a/b, atomic `current` pointer, last-known-good, probation, rollback within 60 s, signed bundle check via envelope (E15-S04)
- [ ] T017 [P] `core/cmd/trellis-boot`: start core at fixed path, `trellisd.next` swap, `trellisd.lkg` restore after 3 failed starts; systemd notify + watchdog, Windows SCM service (K0, ADR-006)
- [ ] T020 [P] CI: core size ratchet (trellisd <= 15k first-party lines, trellis-boot <= 600) and `schema/v1/core-api.json` additive-only compatibility test (E15-S03, E15-S05)

Wave 2
- [ ] T013 `accounts` + `supervisor` Windows: local user outside Administrators, logon rights denied, workspace ACL agent+SYSTEM, LogonUser + CreateProcessAsUser + Job Object, same 20-path test (E05-S03, E05-S10 part)
- [ ] T014 [P] `core/internal/sandbox` + `fence` Linux: bwrap with seccomp, Landlock fallback, nftables `inet trellis` per-skuid drop with loopback port range, `trellisd doctor` check (E05-S05)
- [ ] T018 [P] `aux/packages/aux-node`: minimal node service run as `trellis-svc`, heartbeat over aux-sdk, health method, stderr to core

Wave 3
- [ ] T015 `fence` Windows: WFP filters keyed to agent SID, loopback exception, from spike W1 (E05-S10)
- [ ] T019 [P] `core/internal/telemetry` + `stop`: flight recorder ring (10 min), `ctl status/rollback/quarantine/stop` and stop file with aux dead (E15-S06 local, E15-S07, E27-S03)
- [ ] T021 End-to-end acceptance: the seven scenarios of spec 002 scripted; run on the disposable Linux VM and the Windows host; results attached

## Carried review findings (fold into wave 2 briefs)

From T012 review cycle 3 (passed with 4 low findings, merged 2f8709f). Add to the T013 brief (same package area) as must-fix:
- `accounts.go:192` Create: if the ledger append fails after the OS user is made, roll back (remove user, home, workspace) so a retry does not hit E_CONFLICT.
- `accounts_linux.go:174` removeOS: delete home/workspace before `userdel`, or record `agent.removed` even when cleanup partly fails, so the ledger never misses a removal.
- `accounts_linux.go:276` ensureParentDirRoot0755: only chmod/chown a dir it created; never retouch an existing system dir passed via `--homes-dir` and similar flags.
- From cycle 2, still open: privileged test must use a temp root, not `/var/lib/trellis`; denial test must accept only EACCES/EPERM/EROFS/ENOENT; `ctl agent` must not open `ledger.db` while `trellisd serve` runs (route through the core API).
