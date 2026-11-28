---
title: vault user-level DPAPI scope and key migration
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_d986ebee
id: l-a901558a
scope: repo
status: active
src: agent
touches:
  - core/internal/vault/vault.go
  - core/internal/vault/vault_unix.go
  - core/internal/vault/vault_windows.go
  - core/cmd/trellisd/main.go
---

Added KeyScope (user|machine) and vault.Migrate in core/internal/vault/vault.go, vault_unix.go, and vault_windows.go. On Windows, platformProtectKey uses DPAPI user scope when non-elevated and CRYPTPROTECT_LOCAL_MACHINE when elevated, tagging szDataDescr with trellis-vault:<scope> (treating empty legacy descriptions as machine scope) so Migrate is idempotent without overwriting vault.key.bak. applyACLForScope grants Full Access to the current user SID for user scope while preserving SYSTEM+Administrators+SYSTEM owner for machine scope. Added runVault in core/cmd/trellisd/vault.go; core/cmd/trellisd/main.go was outside owns: so dispatch in runContext remains to be wired.
