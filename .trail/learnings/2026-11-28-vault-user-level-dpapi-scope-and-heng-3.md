---
title: vault user-level DPAPI scope and key migration
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_d986ebee
id: l-0ef68f85
scope: repo
status: active
replaces: l-07ffdbec
src: agent
touches:
  - core/internal/vault/vault.go
  - core/internal/vault/vault_unix.go
  - core/internal/vault/vault_windows.go
  - core/cmd/trellisd/vault.go
  - core/cmd/trellisd/main.go
---

Added KeyScope (user|machine) and vault.Migrate in core/internal/vault/vault.go, vault_unix.go, and vault_windows.go. On Windows, platformProtectKey uses DPAPI user scope when non-elevated and CRYPTPROTECT_LOCAL_MACHINE when elevated, tagging szDataDescr with trellis-vault:<scope> (treating empty legacy descriptions as machine scope); applyACLForScope grants Full Access to the current user SID for user scope while preserving SYSTEM+Administrators+SYSTEM owner for machine scope. On Linux, platformProtectKey tags vault.key with trellis-vault:<scope>: while platformUnprotectKey accepts legacy untagged 32-byte keys as empty scope so Migrate writes vault.key.bak and is idempotent on Linux too. Added runVault in core/cmd/trellisd/vault.go and wired case "vault" in runContext plus the vault line in usageText in core/cmd/trellisd/main.go (tested by TestRunContextDispatchesVault) so trellisd vault migrate --to user|machine is dispatched from the real entry point.
