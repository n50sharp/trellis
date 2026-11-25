---
title: "aux bundle in release and installers, on a running node"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_5ddb909e
cost: { minutes: 9, tokens: 72561 }
id: l-0b76a9ff
scope: repo
status: active
replaces: l-10b9c9df
src: agent
touches:
  - core/cmd/trellisd/ctl_stage.go
  - scripts/release.sh
  - packaging/get/install.ps1
---

Decided: release.sh builds aux-<os>-<arch>.tar + .sig.json (kind aux over manifest.json) and an owner-keys.json (public key of the signing key, in SHA256SUMS); installers fetch all three, check them against the pinned SHA256SUMS, and run trellisd ctl stage --activate --owner-keys <fetched file>. ctl stage runs on a RUNNING node: serve holds the ledger lock, so runCtlStage falls back to openLedgerShared (ledger opened without the lock; Manager requires a ledger writer, nil fails with 'ledger writer is required'). Aux node_modules is installed with pnpm --prod in the bundle dir (plain copy only when pnpm is missing). Node runtime comes from TRELLIS_RELEASE_CACHE per platform-pack.json. Ruled out: signing the tar (Stage verifies manifest.json). Watch out: test_release.py clones the repo, so old cases need --no-aux.
