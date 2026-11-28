# Install Trellis as your normal user (R33, v0.10.5)

Decided 28 Nov 2026: **normal user by default, optional Isolation switch** (plan: `docs/spec/notes/r33-user-level-services.md`).
This page is card 1: install and start. Per-agent accounts, the vault key and the Isolation switch are later cards.

## Two modes

| | `--mode user` (default) | `--mode system` (Isolation) |
|---|---|---|
| Admin / sudo | not needed, no UAC prompt | needed |
| Windows | per-user scheduled task `TrellisBoot-User`, "At log on", least privilege, restart on failure; no service, no SYSTEM | service `TrellisBoot` as LocalSystem |
| Linux | `systemd --user` unit `trellis-boot.service` | root unit from the `.deb` |
| Files, Windows | `%LOCALAPPDATA%\Trellis\{bin,core,config,policy,logs,agents,ws}` | `C:\Program Files\Trellis`, `C:\ProgramData\Trellis` |
| Files, Linux | `~/.local/share/trellis/{bin,core,agents,ws,logs}` and `~/.config/trellis/{core.toml,owner-keys.json,policy}` (XDG dirs honoured), unit in `~/.config/systemd/user` | `/opt/trellis`, `/var/lib/trellis`, `/etc/trellis` |
| Agents run as | you (same OS user) | their own `trellis-a-<agent>` accounts |

User mode loses the per-agent OS wall (see the plan note for the exact list). Every fallback is recorded in the ledger; the
terminal per-command OK, policy and Stop still apply.

## Commands

Linux (as your normal user, no sudo):

```sh
sh install.sh <join-arg>                 # same as --mode user
sh install.sh --mode user --uninstall [--purge]
sh install.sh --mode user --check
sudo sh install.sh --mode system <join-arg>   # isolation install, as before
```

Windows (normal PowerShell, no "Run as administrator"):

```powershell
.\install.ps1 <join-arg>                 # same as -Mode user
.\install.ps1 -Mode user -Uninstall [-Purge]
.\install.ps1 -Mode system <join-arg>    # Administrator prompt, as before
```

Running as root (Linux) or from an elevated prompt (Windows) with **no** `--mode` keeps today's system install, so the install
line printed by `trellisd node invite` keeps working. Naming `--mode user` as root is refused.

`trellis-boot install|uninstall [--mode user|system]` does the unit/task step alone (default `user`); the installers call it
after the binaries and policy are in place and the aux bundle is staged.

## Start at boot (Linux)

A user unit starts when you log in. To start at boot with no login, one admin step, once:

```sh
sudo loginctl enable-linger $USER
```

Windows: the task starts at your logon; the PC must be logged in for the minion to be online.

## Never two copies

A user install **refuses** (exit 3, plain message) while a system install is running (`trellis-boot.service` active, or the
`TrellisBoot` service running). Moving an existing system install to your user is a scripted migration (R42), not this
installer: stop and remove the system one first, or keep it with `--mode system`. Two OS users on one PC each need their
own install, and on Windows the default aux pipe name is shared, so only one user install can run at a time for now.

## Upgrade and rollback

`trellis-boot` keeps last-known-good, probation (3 failed starts) and rollback in the user `bin` folder, no admin: Linux
renames in place, Windows renames the running `trellisd.exe` aside and writes the new one, then restarts.
