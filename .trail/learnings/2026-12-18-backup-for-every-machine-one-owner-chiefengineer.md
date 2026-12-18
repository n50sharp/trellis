---
title: "backup for every machine: one owner key, local backups, restore breaks sync"
author: ChiefEngineer
date: 2026-12-18
branch: main
id: l-eb6f7ca2
scope: repo
status: active
src: agent
touches:
  - core/internal/backup/backup.go
  - core/internal/backup/restore.go
  - core/internal/fleetd/replicate_server.go
  - aux/packages/aux-node/src/wire_tail_overlord.ts
---

Decided: each machine backs itself up with the same backup.Run, sealed to ONE fleet owner key, because the Overlord already imports every minion's backup_run (sensitivity internal, backup.go:178; only secret is withheld, replicate_server.go:111), so listing each machine's last backup needs no new network path. Ruled out: minions shipping backups to the Overlord (it already holds their non-secret ledger; one disk becomes the single loss point) and a restore started remotely from the Overlord (it needs the owner private key on the target machine, against backup.go:68). Watch out: backup.go:233-242 needs realm_id and LoadIdentity, which a minion lacks; restore.go:108-112 always writes role overlord; backup.go:216-262 never saves the vault; restore.go:72-91 deletes auxConfigDir() and aux .db files chosen by env or default, not by --state-dir, so pin TRELLIS_AUX_CONFIG and --aux-state in every test; replicate_server.go:99-110 drops seqs at or below head and leaves gaps unacked while replicate.go:80-88 never rewinds, so any restore from an older backup stalls that machine's sync; wire_tail_overlord.ts:103 drops aux.toml target and keep.
