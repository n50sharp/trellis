# Windows permanent proof (T153, spec 011 decision 8, PRD E24-S03)

## What is proved
On a real Windows host with Defender on: the signed `trellisd.exe` runs as the `TrellisBoot` service
(LocalSystem, start type Automatic, recovery restarts without limit), survives a killed `trellis-boot.exe`,
and after a reboot starts by itself with nobody logged in (session 0, no explorer owner) and shows online
in `trellisd node list` (checked by the runner on the overlord, node id from `--node`, default the ssh host).

## How to run (O12c, O12e)
Needs the host (`ryzen` by default, `RYZEN_HOST=` or `--ryzen` to change) reachable by an elevated ssh
session, with Trellis installed by `install.ps1` (T143).

    bash scripts/winperm-win.sh --dry        # plan only, no host
    bash scripts/winperm-win.sh              # first half only, no reboot (default; O12c)
    bash scripts/winperm-win.sh --reboot     # first half, reboot, wait up to 5 min, -AfterReboot (owner asks)

The runner copies `scripts/winperm.ps1`, prints one `[PASS]`/`[FAIL]` line per check, ends with `PASS` or
`FAIL`, and writes the log to `docs/windows-permanent.txt`. Checks: Defender real-time protection; service
exists, Automatic, LocalSystem, recovery restart; exe path: service PathName is `trellis-boot.exe` in `C:\Program Files\Trellis\bin` and `trellisd.exe` exists there;
Authenticode status Valid and signer; `trellisd doctor` exit 0; kill trellis-boot and the service returns;
after reboot: service Running, session 0, no logged-in user, node online.

## The certificate step (owner)
Authenticode must report `Valid`, so the exe needs a certificate the host trusts. Either:
1. a real code-signing certificate: sign `trellisd.exe` and `trellis-boot.exe` with it; or
2. a self-signed one: create a code-signing certificate, sign both files, then import its public part into
   `Trusted Root Certification Authorities` and `Trusted Publishers` on the host (elevated
   `Import-Certificate`). Then Windows trusts it and the check passes.

Do this before the run; the runner only checks, it never signs or installs a certificate.
