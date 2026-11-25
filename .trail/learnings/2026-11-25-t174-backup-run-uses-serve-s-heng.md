---
title: "t174 backup_run uses serve's ledger writer"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_1aebf424
cost: { minutes: 6, tokens: 1335 }
id: l-2b3a2c7f
scope: repo
status: active
replaces: l-574e7f87
src: agent
---

Under serve, backup.Run appends its one backup_run event through serve's own ledger writer: main.go serve calls setBackupLedger(w) (cmd/trellisd/backup.go) right after ledger.Open, which sets backup.Ledger. Without that line RPC and scheduled backups wrote no backup_run (backup_rpc_test set backup.Ledger by hand, so it hid the gap). Only the in-process CLI with serve stopped sets OpenOwnLedger and opens its own writer; a second writer under serve would fork the hash chain.
