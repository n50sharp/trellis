---
title: "R33 card 1: user-level install is a Layout plus Runner, system mode untouched"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_ec1c51e0
cost: { minutes: 24, tokens: 225751 }
id: l-9e9ceee5
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellis-boot/main.go
  - docs/spec/notes/r33-user-level-services.md
  - core/internal/boot/platform_linux.go
  - packaging/get/install.sh
  - packaging/linux/trellis-boot.service
  - core/cmd/trellisd/main.go
  - core/internal/boot/platform_windows.go
  - packaging/get/install.ps1
  - packaging/get/test-install.ps1
---

Decided: new package core/internal/install holds LayoutFor(mode, Env) (paths), SystemdUnit / WindowsTaskXML (rendered units) and Apply/Remove behind an injectable Runner, so both modes' paths and unit files are tested as a normal user on any OS. trellis-boot install|uninstall takes --mode user (default) | system; system keeps boot.InstallService (SCM, LocalSystem). User mode on Windows is a per-user schtasks logon task TrellisBoot-User from UTF-16 XML (InteractiveToken, LeastPrivilege, no password, no /RU); Linux is a systemd --user unit (no User=, no StateDirectory=, WantedBy=default.target). Aux has no own unit: core starts it, so one boot unit per mode. user mode passes --owner-keys <config>/owner-keys.json --mode user to trellis-boot run, and loadOwnerKeysMode tolerates the file missing (installer copies it after ctl stage). Serve args in user mode name every path (--core-config --homes-dir --workspaces-dir --state-dir) because the compiled-in defaults (budget.DefaultConfigPath, accounts homes, egress, fleetd pending.authkey, sandbox.toml) are /etc/trellis or ProgramData paths. Installers: install.sh/install.ps1 get --mode/-Mode; run as root (or elevated prompt) with no mode keeps the system install so the sudo install line from trellisd node invite still works; TRELLIS_ROOT test hook also keeps system mode. Refusal beside a running system install: systemctl is-active trellis-boot.service / sc query TrellisBoot RUNNING (Go CheckNoRunningSystemInstall, sh refuse_beside_system_install, ps1 Assert-NoRunningSystemInstall), exit 3. Ruled out: adding an install subcommand to trellisd (main.go not owned); editing scripts/test_install*.py (not owned) so ps1 text pins (boot install --bin-dir, Remove-OldBootTask then Stop-BootService lines, one '& $boot install ' site) are kept by making those functions no-ops in user mode and calling the user registration as & $boot @userInstallArgs. Watch out: the Windows aux pipe name stays \\.\pipe\trellis-core (shared by OS users, one user install at a time); the other compiled-in system defaults listed above still need a follow-up card (env or flag override) before a user-mode core fully avoids /etc paths; user-mode Set-VaultAcl is a no-op (no DPAPI user scope yet, that is card 3).
