---
title: restore writes the overlord role file back
author: Heng
date: 2026-11-25
branch: land-s14
id: l-cf328f1a
scope: repo
status: active
src: agent
touches:
  - core/internal/backup/restore.go
---

decided: Restore (core/internal/backup/restore.go) puts the overlord role file back with the rest of the state, so a restored overlord still comes up as an overlord (e2e009 F4 found it returned role-less). ruled out: re-running 'trellisd role set' after restore, since that needs the owner and hides the loss. watch out: a new file in the backup set needs a line in restore_test.go too.
