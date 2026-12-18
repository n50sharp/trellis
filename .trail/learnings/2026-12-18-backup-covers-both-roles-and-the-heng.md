---
title: Backup covers both roles and the vault without a new vault export
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_bad789fc
cost: { minutes: 5, tokens: 9936 }
id: l-38653690
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/backup_test.go
  - core/internal/backup/backup.go
  - core/internal/api/backup_rpc_test.go
---

## Decided
- One backup run for both roles. `write` in core/internal/backup/backup.go asks `nodeRole` (backup.go:427): an overlord seals realm.key, a minion copies realm/pin.json and writes its highest epoch; it never calls realm.LoadIdentity on a minion (that was the main-branch failure). manifest.json keeps v 1 and gains `role`; a missing role reads as overlord (format.go `Manifest.role`), so old backups still restore.
- Vault without a new export from core/internal/vault. The card asked for the vault data key sealed to the owner key, but only the unexported platformUnprotectKey (vault_unix.go:107, vault_windows.go:221) unwraps it. Instead `readVault` (backup.go:459) copies vault.json and vault.key to a scratch dir, opens that copy with vault.Open and reads every live secret with Use, then seals the list (scope, name, agents, value) as core/vault.enc. Restore (restore.go:219) puts them into a fresh vault, which makes a new data key wrapped for that machine (DPAPI or a 0600 file). Reading the copy keeps the live vault's last_used as it was.
- core/vault.enc is always written, even with no secrets, so a minion backup always holds something that proves the owner key. Restore refuses a minion backup without it.
- Restore order (restore.go): verify, open every sealed part, then take the ledger lock (restore.go:109), then write. A wrong key fails before the lock, so the CLI does not even create the state dir. A minion needs no --bump-epoch and gets no restore_done event (bk0 restore order step 6; bk1c owns the sync). Its highest epoch never goes down (restore.go:123 keeps the machine's own when the realm matches).
- The dirs outside the state dir (Dirs: AuxConfig, AuxState, CoreConfig, Homes) are `json:"-"` on RunParams, so an RPC can never point serve at other dirs. `trellisd backup run` with any dir flag runs in-process under the ledger lock (cmd/trellisd/backup.go:91). Package tests point every default at temp dirs in TestMain (backup_test.go) through `defaultCoreConfig`/`defaultHomes` and the TRELLIS_AUX_* env.

## Tried and ruled out
- Copying vault.key into the backup: on Windows it is DPAPI-wrapped and would not open on another machine, and a plain copy is not sealed to the owner key.
- Reading the live vault with Use: Use writes last_used on every secret, so the backup would make every secret look used.

## Watch out
- serve hands the backup package only its ledger writer (main.go:514 setBackupLedger). In user-mode installs serve's --core-config and --homes-dir do not reach the backup package, so a backup run by serve reads the system defaults (dir of budget.DefaultConfigPath, accounts.DefaultConfig().HomesDir). Fixing that needs main.go, which bk1a does not own.
- Not carried by a restore: revoked secrets, and the created/rotated/last_used times (Put makes them new, by core:restore). The puts wait as pending secret.changed events in vault.json until serve flushes them.
- Aux state restore deletes the *.db files and overwrites the saved files, but leaves files added after the backup. Agent skills/ and notes/ dirs are replaced whole; panes/ and checkpoints/ are not saved (owner decision O4; card names skills and notes only).
- core/internal/api/backup_rpc_test.go runs Run over RPC with the default dirs (read-only on the test machine); not in bk1a owns.
- Not done here: the aux schedule on minions and the per-machine list (bk1b), the fleet sync after a restore (bk1c).
