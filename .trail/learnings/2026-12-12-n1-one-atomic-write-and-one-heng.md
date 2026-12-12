---
title: "N1: one atomic write and one create-exclusive in fsx"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_555bcd8c
cost: { minutes: 5, tokens: 54289 }
id: l-a73a73b6
scope: repo
status: active
src: agent
touches:
  - core/internal/fsx/fsx.go
  - core/internal/fsx/fsx_test.go
---

Decided: core/internal/fsx holds WriteAtomic (temp in same dir, fsync, chmod perm, rename, temp removed on any failure) and CreateExclusive (0600, O_EXCL, fsync, remove half-written file). broker/grant.go createExclusive deleted (calls fsx directly); supervisor runSystemctl/runWinCmd were byte-identical, now one runCmd in restart_cmd.go (no build tag). realm.go keeps two one-line aliases (createExclusive var, writeAtomic(path,data) at 0600) only because identity.go, role.go, pin.go call those names and are not in this card's owns. Ruled out: swapping boot.writeAtomic (fixed path+'.tmp' name, no fsync, perm from umask) and release.atomicWriteFile (chmod before write, 'release:' error wrapping, atomicReplaceFile = dir fsync on Linux / MoveFileEx write-through on Windows): bodies differ, so replacing them would change behaviour. Also left vault writeAtomicForScope, tailnet writeAtomicFile, cred.WriteKeyAtomic. Watch out: a later card may point realm callers at fsx.WriteAtomic directly and delete the two aliases; boot would only join fsx if an fsync there is accepted.
