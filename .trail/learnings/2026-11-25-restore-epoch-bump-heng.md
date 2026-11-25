---
title: restore epoch bump
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_9ce08fb6
cost: { minutes: 9, tokens: 74705 }
id: l-2f09899f
scope: repo
status: active
src: agent
---

backup.Restore(RestoreConfig) verifies manifest, opens realm.key.enc BEFORE writing anything (wrong key leaves state untouched), then replaces state files and bumps epoch via Identity.Bump past max(manifest, realm epoch file, ledger realm_* payloads). Ledger epoch scan reads payload_ct best-effort (internal events may be encrypted). Serve lock is injected (RestoreConfig.Lock) so the backup package stays lock-free; cmd uses acquireLedgerLock. Watch out: backup.Ledger is a package global set by serve tests; restore_test resets it.
