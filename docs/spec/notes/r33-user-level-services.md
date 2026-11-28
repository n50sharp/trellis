# R33: Trellis services at user level instead of administrator (plan only, v0.10.5)

Status: plan for Cheng to decide. No code in this card. 28 Nov 2026.

## In plain words (owner summary)

**What you asked:** "the services for trellis should be user level not administrator."

**Today.** Trellis starts at boot as the most powerful account on the machine (Windows: LocalSystem service
`TrellisBoot` plus an aux task as SYSTEM; Linux: root systemd units). It then creates one small, powerless OS
account per agent (`trellis-a-<agent>`), and every agent runs as its own account. That is why one agent
cannot read your files, another agent's files, or Trellis's key vault. Creating those accounts and starting
processes as them is the part that needs administrator rights.

**What "user level" gives you.** Installing needs no admin prompt. Trellis runs as you, so it sees your
files and apps directly and nothing runs as SYSTEM or root.

**What you lose (exact).** Per-agent accounts cannot exist without admin. If Trellis runs as you, every
agent also runs as you. An agent could then reach, in the same way you can:
1. Your whole home folder, documents, browser profiles, saved logins and cookies, SSH keys.
2. Other agents' workspaces and the Trellis vault and ledger files (all owned by you, so no wall between them).
3. Anything you are signed in to on that PC (Windows: your DPAPI-protected secrets, which any process of
   yours can decrypt).
4. Kill, edit or replace Trellis itself, including its policy and the upgrade files (today only admin can).
It could not reach other users' files or change the system (install services, drivers). On Linux a weaker
sandbox (bubblewrap + seccomp + Landlock) still hides most of those paths from agents; on Windows there is
no equivalent sandbox today, so the loss is bigger there.

**Other changes:** Trellis starts only after you log in (Linux can start at boot with "lingering"); a second
OS user on the same PC needs their own copy of Trellis; the PC must be logged in for a minion to be online.

**Recommendation: Option B (hybrid), default to user level.** Core and aux run as you. One tiny
admin-installed helper keeps per-agent accounts for people who want isolation. Today's prototype rule is
"open by default", so ship user-level as the default install, keep the helper optional ("Isolation: on/off"
on the Welcome page), and say plainly on that page what is lost when it is off. About 6 cards, 2 waves.

## Today (evidence)

| Piece | Windows | Linux |
|---|---|---|
| core `trellisd` + boot shim `trellis-boot` | SCM service as LocalSystem | systemd system unit, root (architecture section "trellis-boot", line 83-84) |
| aux (browser, extension host, UI) | scheduled task as SYSTEM | systemd system unit, root |
| agent identity | local account `trellis-a-<agent>`, non-admin, private home, created by `core/internal/accounts/accounts_windows.go`; launched inside a Job Object (`core/internal/supervisor/launch_windows.go`) | Unix user `trellis-a-<agent>`; launch sets `syscall.Credential{Uid,Gid}` (`core/internal/supervisor/launch_linux.go:108`) which needs root or CAP_SETUID |
| sandbox | none beyond account + ACLs + Job Object (`core/internal/sandbox/sandbox_other.go`) | `core/internal/sandbox/sandbox_linux.go`: bwrap + seccomp BPF, Landlock fallback (`trellisd sandbox-exec`). Not root-only by design [unverified on a host with user namespaces disabled] |
| vault, state dirs | ACL SYSTEM + Administrators only; data key wrapped with DPAPI **machine** scope (`core/internal/vault/vault_windows.go:18,175`) | owned by root, mode 0700 (`vault_unix.go`) |
| network | tailnet node via tsnet inside core (no OS-level VPN needed) | same |

Checked in the code: the three admin-only operations are (1) creating/deleting agent accounts, (2) launching a
child as another account, (3) writing SYSTEM/Admin-only ACLs and DPAPI machine scope. Everything else
(sockets, SQLite, ledger, NATS, tsnet, browser pane) works as a normal user [reasoned from the code, not yet run].

## Option A: everything as the signed-in user

- **Windows:** per-user scheduled task "At log on" (or Startup folder), no service, no SYSTEM. Installer
  writes to `%LOCALAPPDATA%\Trellis`; no UAC prompt.
- **Linux:** `systemd --user` units, `loginctl enable-linger` so it starts at boot without a login (that one
  command needs admin once; without it, it starts at login).
- **Agents:** run as the same user. `accounts` becomes a no-op (home = a subfolder). Windows keeps the Job
  Object (kills children, caps memory/CPU); Linux keeps bwrap/Landlock/seccomp if user namespaces are enabled.
- **Vault:** DPAPI **user** scope instead of machine scope; Linux 0700 owned by the user. Protects against
  other OS users, not against agents (same user).
- **Terminal per-command OK, policy, ledger, Stop button:** unchanged (they live in core logic, not in OS
  rights). Their value goes up: they become the only wall between an agent and your files.
- **Upgrades/probation:** `trellis-boot` keeps last-known-good and rolls back after 3 failed starts, but
  needs write access to its own install dir: fine in `%LOCALAPPDATA%`/`~/.local`. Replacing a running exe on
  Windows needs the same rename-and-restart trick as today. The old system-service self-upgrade path must be
  split from the new user-level one.
- **Multiple OS users on one PC:** one Trellis per user, each its own port/state; they cannot share a vault.
  The tailnet node name and the join token must be per user.
- **Breaks:** anything that assumed root: privileged tests (`*_privileged_*_test.go`), the
  `accounts` ACL checks, E05 isolation acceptance stories (E05-S01/S02), the ACL-based vault checks.

## Option B: hybrid helper

A tiny binary `trellis-priv` (installed once with admin / sudo, a service or setuid-free socket-activated unit),
which does only three things on request from the user-level core over a local pipe/socket restricted to that
user: create/delete an agent account, launch a process as that account, apply an ACL. Core and aux run as
the user. If the helper is not installed, core falls back to Option A behaviour and says so in the ledger and
on the page.
- Keeps today's isolation for people who accept one admin step; keeps no-admin install for everyone else.
- Cost: a new privileged surface to secure (it must only accept the owner's user, only create `trellis-a-*`
  accounts, never run arbitrary commands as root), two code paths to test.

## Recommendation, effort, migration

**Pick Option B**, user-level as default. Prototype rule says open by default, so no new gate: isolation is a
switch the owner sets, and every fallback is recorded in the ledger.

Cards (each: tests first, one Windows + one Linux check on ryzen):
1. User-level install paths and units (Windows per-user task; Linux `systemd --user` + lingering) - M.
2. `accounts`/`supervisor` mode "same-user" (no account creation, no Credential) - M.
3. Vault key: DPAPI user scope + file-perm vault, migration of the existing machine-scope key - M.
4. `trellis-priv` helper (accounts, launch-as, ACL) with a narrow protocol - L, split in 2.
5. Welcome-page "Isolation on/off" with plain-words loss list and ledger entries - S.
6. Windows sandbox gap note: AppContainer or restricted token as a later card (not in v0.10.5) - L, v0.11.

**Migration:** per machine, scripted (R42 script), owner told before each step (effibit01 especially, antivirus
off first): stop `TrellisBoot`/units; export state (`backup`); re-key the vault from machine to user scope;
move state dirs to the user's profile and chown to the user; install the user-level task/unit; start;
verify the ledger chain; remove the old service last so rollback stays possible (restore from backup).
Order: Linux minion, ryzen, effibit01. Agent accounts `trellis-a-*` are left in place until the helper
(Option B) is installed or the owner removes them.

**Not decided here / for Cheng:** whether the Windows loss (no sandbox) is acceptable for effibit01;
whether the helper should ship in v0.10.5 or only the same-user mode.
