---
title: Windows pane launch needs the agent logon password
author: Heng
date: 2026-11-25
branch: main
id: l-1a2ff327
scope: repo
status: active
src: agent
touches:
  - core/internal/proc/pane.go
---

Decided: core/internal/proc/pane.go sets spec.Password from paneCredential (proc_windows.go: Accounts.Credential; Linux returns empty). supervisor/launch_windows.go logs on the agent user with LogonUserW, which refuses an empty password, so without it no browser pane starts on a Windows minion (T130 review).
