---
title: "T174 backup: ledger append needs the serve writer"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_1aebf424
cost: { minutes: 11, tokens: 99010 }
id: l-574e7f87
scope: repo
status: active
src: agent
touches:
  - core/internal/backup/backup.go
  - core/internal/backup/backup_test.go
  - core/internal/backup/crypt.go
  - core/internal/backup/crypt_test.go
---

Decided: backup.Run(stateDir, RunParams) keeps the T169 stub signature; backup_run is appended through package var backup.Ledger (serve's ledger.Writer) else a fresh ledger.Open of <state>/ledger.db. Ruled out: a second writer while serve runs (Writer caches head, forks the hash chain). Watch out: nothing sets backup.Ledger in serve yet (api/tail.go or main.go must set backup.Ledger = ledger writer, files not owned by T174). Status reads <state>/backup/last.json written by Run. Realm key sealed with X25519+HKDF+AES-GCM (crypt.go); owner.pub is PKIX PEM at <state>/backup/owner.pub.
