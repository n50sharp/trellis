---
title: "Windows vault: an elevated admin token cannot set the SYSTEM owner without SeRestorePrivilege"
author: Heng
date: 2026-11-25
branch: main
id: l-5f3a35fb
scope: repo
status: active
src: agent
touches:
  - "core/internal/vault/vault_windows.go#applyACL"
---

Decided: applyACL still sets owner SYSTEM when elevated, but on ERROR_INVALID_OWNER it enables SeRestorePrivilege (enableRestorePrivilege) and retries, then falls back to the protected SYSTEM+Administrators DACL without the owner. Why: a UAC-elevated interactive admin holds SeRestorePrivilege DISABLED, so trellisd ctl secret put/list from an admin PowerShell died with vault: write key file: This security ID may not be assigned as the owner of this object; LocalSystem and the OpenSSH admin token have it enabled, which is why the privileged lanes over ssh never saw it. Watch out: test Windows ACL code under an interactive elevated token (scheduled task, LogonType Interactive, RunLevel Highest), not only over ssh. Proven on ryzen 25 Nov: old exe fails, new exe stores node/demo-test under that token.
