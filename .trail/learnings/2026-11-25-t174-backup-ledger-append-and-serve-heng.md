---
title: "T174 backup: ledger append and serve writer"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_1aebf424
cost: { minutes: 1, tokens: 36346 }
id: l-8c9c3a0a
scope: repo
status: active
replaces: l-574e7f87
src: agent
---

backup.Run(stateDir, RunParams) keeps the T169 stub signature. backup_run is appended through package var backup.Ledger (serve's ledger.Writer). When nil: with OpenOwnLedger set (in-process CLI, no serve) Run opens its own writer on <state>/ledger.db; otherwise it skips the event, because a second writer forks serve's cached head and breaks every later serve Append (seq PK). OPEN: serve main.go must set backup.Ledger = w after ledger.Open (file not owned by T174), until then RPC/scheduled backups record no backup_run. Status reads <state>/backup/last.json. Realm key sealed X25519+HKDF+AES-GCM (crypt.go); owner.pub is PKIX PEM at <state>/backup/owner.pub.
