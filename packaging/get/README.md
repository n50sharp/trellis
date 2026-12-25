# packaging/get: the install line (T080)

Spec 007 design decisions 4, 5 and 15; scenarios 1 and 2; story E24-S01; docs/spec/03-architecture.md 6.1.

The overlord serves this directory's `install.sh` and `install.ps1`, plus the release files (`SHA256SUMS`, the
`.deb`, `windows-amd64/*.exe`, `policy/*`), at `<get_url>` = `http://<overlord>:4443/get` (tsnet, plain HTTP inside
WireGuard). `trellisd node invite --os linux|windows` prints one of the lines below with the placeholders filled.
These formats are binding: the invite command prints exactly them.

## Trust chain

1. The pasted line pins `<sha256>`, the SHA-256 of `install.sh` or `install.ps1`, and refuses to run a script with
   another hash.
2. The join argument pins `sums_sha256`, the SHA-256 of `SHA256SUMS`. The script checks it before it reads
   `SHA256SUMS`.
3. Every downloaded file is checked against `SHA256SUMS` before anything is installed. On any mismatch nothing
   outside a private temp dir has been written.

## Join argument

`t7.<base64url(JSON)>` (unpadded base64url of compact JSON) with the keys
`v` (1), `get_url`, `overlord_host`, `overlord_node_key`, `realm_id`, `realm_pub` (hex Ed25519), `epoch`,
`sums_sha256`, `invite`, `authkey`, `os` (`linux` or `windows`). An unknown prefix or `v` is refused (exit 2).

A group on a local network (v1.5.0) has two more keys, `net` (`local`) and `overlord_addr` (the main machine's address,
an IP address), and no `authkey`. `overlord_host` is the main machine's computer name, `overlord_node_key` starts with
`lan:`, and `get_url` is plain `http://` to the address (the hashes above check the files). A Tailscale line has neither
`net` nor `overlord_addr`. `install.ps1` then writes `network = "local"` in `[fleet]`, puts `overlord_addr` in the pin,
writes no auth key file and adds no firewall rule on a machine. `install.sh` cannot join such a group in this version:
the main machine makes no Linux line.
The installer writes the `[fleet]` table of the core config, `<state>/fleetd/authkey`, `<state>/fleetd/invite` and
`<state>/fleetd/pin.json` (0600 root, or the vault DACL on Windows), runs `trellisd realm pin`, starts the core and
waits up to 60 s for the link. It never prints the auth key or the invite.

> **R33 (v0.10.5): the installers install for your normal user by default** (`--mode user` / `-Mode user`: no admin, no
> service; Linux `systemd --user`, Windows per-user logon task). `--mode system` is the Administrator install described
> below, kept for Isolation. Run as root or from an elevated prompt with no mode, you still get the system install.
> See `docs/install-user-level.md`.

## Linux (root, Debian or Ubuntu, amd64 or arm64)

```sh
curl -fsSL <get_url>/install.sh -o /tmp/trellis-install.sh && echo "<sha256>  /tmp/trellis-install.sh" | sha256sum -c - && sudo sh /tmp/trellis-install.sh <join-arg>
```

`<sha256>` is the lowercase hex SHA-256 of `install.sh`; two spaces separate it from the path (sha256sum format).
On a host without `sudo` (a fresh container as root) the same line works with `sudo ` removed.

Uninstall: `sudo sh /tmp/trellis-install.sh --uninstall` removes the service, binaries, and `trellis-a-*` OS users,
groups, homes, and workspaces and keeps `/var/lib/trellis/core`; add `--purge` to remove the state and `/etc/trellis`
too. Pass `--check` to verify no service, binary, user, or state is left (exit 0 when clean, 1 with one line per
leftover). Offline: `sudo sh install.sh --from <dir> <join-arg>`, where `<dir>` holds `SHA256SUMS` and the `.deb`; same
checks.

## Windows (PowerShell as Administrator, Windows PowerShell 5.1 or pwsh)

```powershell
$f = "$env:TEMP\trellis-install.ps1"; Invoke-WebRequest -UseBasicParsing -Uri '<get_url>/install.ps1' -OutFile $f; if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne '<SHA256>') { Remove-Item -LiteralPath $f; throw 'trellis: install.ps1 checksum mismatch' }; powershell -NoProfile -ExecutionPolicy Bypass -File $f '<join-arg>'
```

`<SHA256>` is the SHA-256 of `install.ps1` (the comparison ignores case). `-ExecutionPolicy Bypass` applies to that
one `powershell` process only; the machine policy is unchanged.

When `SHA256SUMS` lists `chrome-headless-shell-win64.zip`, `install.ps1` downloads and verifies it, extracts it under
`C:\Program Files\Trellis\browser`, checks `binary_sha256`, and writes `[pane]` (`enabled = true`, `chromium_path`,
`chromium_sha256`) into `core.toml`; otherwise it skips the browser step.

Service and agent part: in a system install, the core runs as the Windows service `TrellisBoot` (LocalSystem, automatic
start, restart without limit), registered by `trellis-boot.exe install`, and the agent part runs as the scheduled task
`TrellisAux` (unless `-CoreOnly` is given; `-Mode user` has no agent part). `install.ps1` sets up and starts the agent
part in the same run, sets desktop control for `-DesktopUser <name>` (default: the user running it, or the user kept in
`aux-run.cmd`), removes any kept core older than `1.5.0`, and moves `%ProgramData%\Trellis\aux` to
`%ProgramData%\Trellis\auxiliary`. The core binaries live at the same path on every install and upgrade
(`C:\Program Files\Trellis\bin\trellisd.exe` and `trellis-boot.exe`); an upgrade stops the task and service, swaps the
files in place and starts them again. A `TrellisBoot` scheduled task from an older install is stopped and unregistered
first; state and pin are not touched. A service still `StartPending` after the wait fails with exit 7 and the service
state plus the last `boot.log` lines.

Uninstall: `powershell -NoProfile -ExecutionPolicy Bypass -File $env:TEMP\trellis-install.ps1 -Uninstall` removes the
`TrellisBoot` service (and an old boot task), the `TrellisAux` scheduled task and its starter files, binaries, browser,
and `trellis-a-*` local users and profile dirs (add `-Purge` to remove `%ProgramData%\Trellis`). Pass `-Check` to verify
nothing is left (exit 0 when clean, 1 with one line per leftover).
Offline: `-From <dir>` with `SHA256SUMS`, `windows-amd64\`, `policy\`, and (in a system install without `-CoreOnly`)
`aux-windows-amd64.tar`, `aux-windows-amd64.sig.json` and `owner-keys.json`. `-From <dir>` without a join argument
upgrades a joined machine. `-WhatIf` parses the argument and checks every checksum without changing anything.

### Network: the switch of a new main machine (v1.5.0)

`install.ps1 -Overlord -From <dir> [-Network tailscale|local] [-Address <ip>]`

- Without `-Network`, a person is asked once (Enter means Tailscale). A script with nobody to ask gets Tailscale and a
  line that says so. An upgrade is never asked. `-Network` is not for a join line, which says it already.
- `-Network local` needs an Administrator and the system install, no `-AuthKeyFile`, a private IPv4 address on a network
  that Windows does not call Public, and free ports 4443 and 4222. It writes `network = "local"` and `local_subnets`,
  adds the inbound rules `Kheira pages` (TCP 4443) and `Kheira machines` (TCP 4222) for private and domain networks and
  that range only, and puts Kheira's certificate into the machine's trusted roots. `-Uninstall` removes the rules and
  the certificate; `-Check` names what is left.
- `-Address <ip>` chooses the address when the machine has several.
- A group never changes its kind: the other `-Network` value is refused (exit 2) with nothing changed. A missing
  Administrator, a Public network, no private address or a taken port stop with exit 3 (with nobody to ask which of
  several addresses, or `-Mode user`: exit 2).

Owner steps: [INSTALL-WINDOWS.md, On a local network](../../docs/INSTALL-WINDOWS.md#8-on-a-local-network-without-tailscale).

## Exit codes (both scripts)

| Code | Meaning |
|---|---|
| 0 | joined (link up), uninstall done, `--check`/`-Check` clean, or `-WhatIf` checks passed |
| 1 | `--check`/`-Check` (or `--uninstall --purge` / `-Uninstall -Purge`) found leftovers |
| 2 | bad, missing or unknown-version join argument |
| 3 | not root or Administrator, unsupported OS or architecture, missing tool |
| 4 | download failed |
| 5 | checksum mismatch (`SHA256SUMS` or an artifact); nothing installed |
| 6 | install failed (package or files, config, key files, `trellisd realm pin`, unit or the `TrellisBoot` service) |
| 7 | the link was not up within 60 s, or on Windows the agent part did not report ready within 120 s |
| 8 | quarantined: running, waiting for `trellisd node approve <id>` on the overlord (printed with the reason) |

## Test-only hooks of install.sh and install.ps1

`TRELLIS_ROOT=<dir>` (path prefix; skips the root check), `TRELLIS_DPKG=<cmd>` (package command), `TRELLIS_PASSWD`,
`TRELLIS_GROUP`, `TRELLIS_USERDEL`, `TRELLIS_GROUPDEL`, and `--no-service` (no systemctl). They exist for
`scripts/test_install.py` and `scripts/test_uninstall.py`; never set them on a real install.
`packaging/get/test-install.ps1` tests `install.ps1` with `-WhatIf` and `-Check` (with `TRELLIS_BROWSER_SHA256` /
`TRELLIS_BROWSER_BIN_SHA256` for fake bundles) and needs no Administrator.

Owner setup guide (setup, install line, Stop, doctor, uninstall): [docs/setup.md](../../docs/setup.md)
