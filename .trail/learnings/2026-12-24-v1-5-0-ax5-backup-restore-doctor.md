---
title: "v1.5.0 ax5: backup, restore and doctor use the auxiliary folders, old backups still restore"
author: factory
date: 2026-12-24
branch: sf/trellis-harness/t_5c67b2b3
id: l-5c67b2b3
scope: repo
status: active
src: agent
touches:
  - core/internal/backup/backup.go
  - core/internal/backup/restore.go
  - core/cmd/trellisd/doctor_aux.go
---

Decided: a new backup holds auxiliary/config and auxiliary/state (core/internal/backup/backup.go:86). Restore takes each of the two from the new name when the backup has it, else from aux/ (restore.go:186). The manifest stays v 1. backup.DefaultAuxConfig (backup.go:148) is the one default for the settings folder; doctor calls it too. Windows: windowsDefault (backup.go:157) gives auxconf or auxstate, the old config\aux or aux\state only when that exists and the new one does not. Linux: release.SystemPlaces from ax3, so state follows the parent of the core state dir and settings stay under /etc/trellis.

The Windows rule is "the new folder does not exist" (the card). docs/v1.5.0/ax13-linux-folders.md 5.2 says "holds a file" for the Linux settings folder, and only Linux uses that here (release.PlacesOf). So on Windows an empty auxconf beside a filled config\aux wins.

Watch out: (1) The linuxPlaces variable (backup.go:79) is the test seam for package backup only. The doctor tests for Linux compare with release.SystemPlaces(""), which reads the real /etc/trellis. (2) Doctor has no state dir here, so it uses the system places for the settings folder and for aux.sock (doctor_aux.go:250). (3) Doctor says "aux.toml is ignored" (doctor_aux.go:220). That is true only for an agent part that reads auxiliary.toml: on this branch's base, auxiliary/packages/aux-node/src/config.ts still reads aux.toml. Card ax6 changes it, and it must ship in the same release. (4) A 1.4.7 core restoring a 1.5.0 backup skips the agent settings and skills without a word (ax0 4.6). (5) On Linux, restore with another --state-dir and no --aux-state now clears databases under that dir's parent, not under /var/lib/trellis. Without --aux-config it still replaces the installed settings folder.

Ruled out: a copy of the Windows default in doctor. Two copies were how the backup and the starter came to name different folders.

Not done: the agent side defaults (ax6); the --aux-config help text in core/cmd/trellisd/doctor.go:72 still says aux.toml; no run on a real Windows machine (the Go tests run on Linux and pass "windows" as the system name).
