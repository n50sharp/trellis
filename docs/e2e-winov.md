# Windows overlord lane (T188)

Proves spec 013 scenario 7 and PRD E24-S08 on a real Windows host: the overlord is installed with
`install.ps1 -Overlord` (service `TrellisBoot`, Defender on), a Linux minion joins from the pasted install line, a
task reaches it, an escalation is answered, `trellisd ctl rollback` runs, then `trellisd backup run` and
`trellisd restore --bump-epoch` run on that host and the minion comes back on the new epoch. The e2e006 S1 to S11
checks that do not depend on the overlord OS run unchanged against the same host.

## How it is built

- The Windows host runs two coordinators (`e2e007.test.exe`, `e2e006.test.exe`, started by `scripts/e2e-winov.ps1`)
  in attach mode: `TRELLIS_E2E_COORD_ATTACH_ADMIN` (admin pipe `\\.\pipe\trellis-core-admin`),
  `TRELLIS_E2E_COORD_ATTACH_STATE`, `_HOST`, `_SERVICE` (default `TrellisBoot`). In attach mode `ensure-overlord`
  adopts the installed overlord instead of spawning one, and never deletes its files.
- The Linux box runs `TestWinOv_Lane` (`core/e2e/e2e007/winov_test.go`, `TRELLIS_E2E_WINOV=1`) and the e2e006
  tests with `TRELLIS_E2E_ROLE=minion` and `TRELLIS_E2E_COORD_URL` pointing at the coordinators. The Linux minion is a
  managed `trellisd` on the runner joined from the invite line (not an LXD container).
- Backup and restore go through the coordinator routes `/v1/winov-backup` and `/v1/winov-restore` (owner key made with
  `trellisd backup init-key` on the host; restore stops the service, restores with `--bump-epoch`, starts it).

## Run

```
sudo -E RYZEN_HOST=ryzen bash scripts/e2e-winov.sh     # real run; needs root (privileged tests, trellisd minion), the host, keys and the certificate step
bash scripts/e2e-winov.sh --dry                     # prints the plan, vets for Windows, touches nothing
```

Keys: `~/.config/trellis-e2e/authkey` (minion) and `authkey-overlord`; output is saved to `docs/e2e-winov.txt`.

## Prerequisite: the certificate

Do the certificate step first, exactly as in `docs/windows-permanent.md`: import the self-signed Authenticode
certificate into Trusted Publishers and Trusted Root on the host, otherwise the signed exes in the dist are refused.

## Notes

- One Windows host only: the Windows-minion half waits for a second Windows machine (plan.md owner question 2).
- The escalation step raises one itself (`/v1/winov-escalate`, an fs.write_outside request on the host broker) and approves it. `ctl rollback` and `restore` run with TrellisBoot stopped (the ledger lock is exclusive on Windows). The Linux minion is a local managed trellisd on the runner, not an LXD container.
- The real run is the orchestrator's (O14f); this card only ships the lane and its dry run.
