# Install Trellis as your normal user (R33, v0.10.5)

Decided 28 Nov 2026: **normal user by default, optional Isolation switch** (plan: `docs/spec/notes/r33-user-level-services.md`).
This page is card 1 (install and start) plus card 4a (the optional admin helper). Launch-as, the vault key and the Welcome-page Isolation switch are later cards.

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

## Isolation: the optional admin helper `trellis-priv` (R33 card 4a)

Off by default. One extra admin step gives every agent its own OS account again.

```
sh install.sh --isolation <join-arg>        # Linux: one sudo prompt at the end
.\install.ps1 -Isolation <join-arg>         # Windows: one UAC prompt at the end
```

What the admin step installs (nothing else, and only with the flag):

| | Linux | Windows |
|---|---|---|
| binary | `/usr/local/libexec/trellis/trellis-priv` (root-owned copy, never your user-writable one) | `C:\Program Files\Trellis\priv\trellis-priv.exe` |
| unit | `trellis-priv-<uid>.socket` + `trellis-priv-<uid>@.service` (systemd, socket-activated, one process per request) | service `TrellisPriv` (LocalSystem) |
| endpoint | `/run/trellis-priv/<uid>.sock`, owned by you, mode 0600 | `\\.\pipe\trellis-priv-<your SID>`, ACL: your SID and SYSTEM |

The helper answers three requests, one per connection, as JSON, and nothing else (anything else is refused):

- `account.create {name}` / `account.delete {name}`: only names matching `trellis-a-[a-z0-9-]{1,32}`.
- `acl.apply {path, account, rights: read|write}`: only for paths inside your Trellis folder (`~/.local/share/trellis`, `%LOCALAPPDATA%\Trellis`), after symlinks are resolved.
- It checks the caller again (kernel peer uid on Linux, token SID on Windows) and logs every request and answer. Your core also writes each request and answer to the ledger (`priv.request`, `priv.answer`).
- `launch.as` (start an agent process as its account) is **not in this version** (card 4b): the helper answers `not_implemented`.

The core finds the helper at start (socket/pipe present and the version handshake answers). With it, `accounts` creates the
agent account, makes the home and workspace as you, and asks the helper to grant that account access. Without it the core
logs once "no admin helper" and keeps same-user mode.

Known limits of this card: on Linux the agent account must be able to walk down to its home, so the folders above your Trellis
folder (for example `~/.local/share`) must allow it; the helper cannot change anything outside the Trellis folder. Starting
the agent as its account is card 4b. Remove the helper with `trellis-priv uninstall` (same owner flags, as admin).
