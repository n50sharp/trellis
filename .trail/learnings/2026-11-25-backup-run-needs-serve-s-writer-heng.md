---
title: "backup_run needs serve's writer"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_1aebf424
cost: { minutes: 3, tokens: 40661 }
id: l-fd010c01
scope: repo
status: active
src: agent
---

Run opens its own ledger writer only when OpenOwnLedger is set (in-process CLI, no serve). Under serve with backup.Ledger nil it skips the event: a second Writer forks serve's cached headSeq and every later serve Append fails the seq PK. Real fix needs one line in main.go serve (backup.Ledger = w) outside this card's owns; left for the orchestrator. Supersedes the fallback-writer behaviour.
